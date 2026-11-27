import { createServer } from 'node:http';

const PORT = Number(process.env.NORMANDY_PHASE3_MOCK_PORT ?? 21425);
const HOST = '127.0.0.1';
const MODEL_ID = 'phase3-mock';
const state = {
  requests: 0,
  toolCalls: 0,
  completions: 0,
  activeRequests: 0,
  peakActiveRequests: 0,
  failuresQueued: 0,
  lastFailure: null,
  terminalResponses: 0,
  requestHistory: [],
  delays: [],
  streamDelays: [],
  openResponses: new Set(),
  lastToolNames: [],
  lastRoundHasTodoTool: false,
  lastRoundHasPriorToolResult: false,
  phase4b2: {
    progressByTree: {},
    completionsByTree: {},
    cancellationsByTree: {},
    pendingByTree: {},
  },
  ciu: {
    requestsByTask: {},
    todoStatusesByTask: {},
    terminalResponsesByTask: {},
    cancelledContinuationsByTask: {},
    contextEvidenceByTask: {},
  },
  knowledge: {
    requests: 0,
    readCalls: [],
    finalResponses: 0,
    readToolSchema: null,
    evidence: {},
  },
};

function messageText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part?.text ?? '').join(' ');
  return '';
}

function continuationQaContext(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const users = messages.filter((message) => message?.role === 'user');
  const lastUserText = messageText(users.at(-1));
  const taskMessage = [...users].reverse().find((message) => /NORMANDY_CIU_QA_TASK=([A-Z_]+)/.test(messageText(message)));
  const taskId = taskMessage ? messageText(taskMessage).match(/NORMANDY_CIU_QA_TASK=([A-Z_]+)/)?.[1] ?? null : null;
  const continuation = Boolean(taskId && lastUserText.startsWith('Continue a tarefa anterior a partir do estado atual desta sessão.'));
  return taskId ? { taskId, continuation } : null;
}

function knowledgeQaContext(body) {
  const users = (Array.isArray(body.messages) ? body.messages : []).filter((message) => message?.role === 'user');
  const lastUserText = messageText(users.at(-1));
  const match = lastUserText.match(/NORMANDY_KNOWLEDGE_QA=PROJECT;ROADMAP=(.+?);HISTORY=(\S+)/);
  return match ? { roadmapPath: match[1], historyPath: match[2] } : null;
}

function requestContextText(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages.map((message) => [
    messageText(message),
    ...(Array.isArray(message?.tool_calls) ? message.tool_calls.map((call) => call?.function?.arguments ?? '') : []),
  ].join(' ')).join('\n');
}

function phase4b2Tree(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find((message) => message?.role === 'user');
  const content = typeof lastUser?.content === 'string'
    ? lastUser.content
    : Array.isArray(lastUser?.content) ? lastUser.content.map((part) => part?.text ?? '').join(' ') : '';
  return /PHASE4B2_TREE_B/.test(content) ? 'B' : /PHASE4B2_TREE_A/.test(content) ? 'A' : null;
}

function holdPhase4b2Response(tree, response) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (released) => {
      if (settled) return;
      settled = true;
      response.off('close', onClose);
      delete state.phase4b2.pendingByTree[tree];
      resolve(released);
    };
    const onClose = () => {
      state.phase4b2.cancellationsByTree[tree] = (state.phase4b2.cancellationsByTree[tree] ?? 0) + 1;
      finish(false);
    };
    state.phase4b2.pendingByTree[tree] = () => finish(true);
    response.once('close', onClose);
    if (response.destroyed || response.writableEnded) onClose();
  });
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error('NORMANDY_PHASE3_MOCK_PORT precisa ser uma porta TCP válida.');
}

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('mock request exceeded size limit'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('mock request was not valid JSON'));
      }
    });
    request.on('error', reject);
  });
}

function isToolRound(body) {
  if (!Array.isArray(body.messages)) return false;
  let lastUserIndex = -1;
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    if (body.messages[index]?.role === 'user') {
      lastUserIndex = index;
      break;
    }
  }
  const currentTurn = body.messages.slice(lastUserIndex + 1);
  state.lastRoundHasPriorToolResult = currentTurn.some((message) =>
    message?.role === 'tool' || (message?.role === 'assistant' && Array.isArray(message.tool_calls)));
  return state.lastRoundHasPriorToolResult;
}

function lastTodoStatus(body) {
  if (!Array.isArray(body.messages)) return null;
  let lastUserIndex = -1;
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    if (body.messages[index]?.role === 'user') {
      lastUserIndex = index;
      break;
    }
  }
  for (let index = body.messages.length - 1; index > lastUserIndex; index -= 1) {
    const message = body.messages[index];
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (let callIndex = message.tool_calls.length - 1; callIndex >= 0; callIndex -= 1) {
      const call = message.tool_calls[callIndex];
      if (call?.function?.name !== 'todowrite' || typeof call.function.arguments !== 'string') continue;
      try {
        const input = JSON.parse(call.function.arguments);
        const status = input?.todos?.[0]?.status;
        if (status === 'pending' || status === 'in_progress' || status === 'completed') return status;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function hasTodoTool(body) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  state.lastToolNames = tools.map((tool) => tool?.function?.name ?? tool?.name).filter((name) => typeof name === 'string');
  state.lastRoundHasTodoTool = tools.some((tool) =>
    tool?.function?.name === 'todowrite' || tool?.name === 'todowrite');
  return state.lastRoundHasTodoTool;
}

function streamChunk(response, id, created, choices) {
  response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: MODEL_ID, choices })}\n\n`);
}

async function sendStream(response, body) {
  const id = `chatcmpl-phase3-${state.requests}`;
  const created = Math.floor(Date.now() / 1000);
  const tree = phase4b2Tree(body);
  const ciu = continuationQaContext(body);
  const knowledge = knowledgeQaContext(body);
  const hasPriorToolResult = isToolRound(body);
  const todoStatus = lastTodoStatus(body);
  const availableTools = hasTodoTool(body);
  const lastUserMessage = [...(Array.isArray(body.messages) ? body.messages : [])].reverse().find((message) => message?.role === 'user');
  const lastUserText = typeof lastUserMessage?.content === 'string'
    ? lastUserMessage.content
    : Array.isArray(lastUserMessage?.content) ? lastUserMessage.content.map((part) => part?.text ?? '').join(' ') : '';
  const singleSendMarker = /QA_SINGLE_SEND_[A-Z_]+/.test(lastUserText);
  const toolRound = knowledge
    ? availableTools && !hasPriorToolResult
    : availableTools && (ciu
      ? ciu.continuation ? todoStatus !== 'completed' : todoStatus === null
      : tree ? todoStatus === null : todoStatus !== 'completed');
  const shouldRunToolRound = !singleSendMarker && toolRound;
  if (knowledge) {
    state.knowledge.requests += 1;
    const readTool = (Array.isArray(body.tools) ? body.tools : []).find((tool) => (tool?.function?.name ?? tool?.name) === 'read');
    if (readTool) state.knowledge.readToolSchema = readTool.function?.parameters ?? readTool.inputSchema ?? null;
    const context = requestContextText(body);
    const previous = state.knowledge.evidence;
    state.knowledge.evidence = {
      globalRule: previous.globalRule || context.includes('CIU_GLOBAL_SHARED_RULE'),
      globalDecision: previous.globalDecision || context.includes('CIU_GLOBAL_SHARED_DECISION'),
      globalSolution: previous.globalSolution || context.includes('CIU_GLOBAL_SHARED_SOLUTION'),
      projectInstruction: previous.projectInstruction || context.includes('CIU_PROJECT_A_CONTEXT'),
      roadmap: previous.roadmap || context.includes('CIU_ROADMAP_ALPHA'),
      history: previous.history || context.includes('CIU_HISTORY_DECISION_BETA'),
    };
  }
  if (ciu) {
    state.ciu.requestsByTask[ciu.taskId] = (state.ciu.requestsByTask[ciu.taskId] ?? 0) + 1;
    const context = requestContextText(body);
    const previous = state.ciu.contextEvidenceByTask[ciu.taskId] ?? {};
    state.ciu.contextEvidenceByTask[ciu.taskId] = {
      globalPlanningInstruction: previous.globalPlanningInstruction || context.includes('recupere o contexto em três escopos'),
      projectAInstruction: previous.projectAInstruction || context.includes('CIU_PROJECT_A_CONTEXT'),
      projectBInstruction: previous.projectBInstruction || context.includes('CIU_PROJECT_B_CONTEXT'),
      projectCInstruction: previous.projectCInstruction || context.includes('CIU_PROJECT_C_CONTEXT'),
      correlatedTask: previous.correlatedTask || context.includes(`NORMANDY_CIU_QA_TASK=${ciu.taskId}`),
    };
  }
  if (tree && shouldRunToolRound) {
    state.phase4b2.progressByTree[tree] = `phase4b2-${tree}-private-progress`;
  }
  if (tree && hasPriorToolResult && todoStatus === 'in_progress') {
    const released = await holdPhase4b2Response(tree, response);
    if (!released || response.destroyed || response.writableEnded) return;
  }
  const delayMs = knowledge ? 0
    : ciu ? shouldRunToolRound ? 0 : state.delays.shift() ?? 0
    : shouldRunToolRound || tree ? 0 : state.delays.shift() ?? 12_000;
  if (delayMs > 0) {
    await new Promise((resolve) => {
      let entry;
      const timer = setTimeout(() => {
        state.openResponses.delete(entry);
        resolve();
      }, delayMs);
      entry = { response, timer };
      state.openResponses.add(entry);
      response.once('close', () => {
        clearTimeout(timer);
        state.openResponses.delete(entry);
        if (ciu?.continuation && !response.writableEnded) {
          state.ciu.cancelledContinuationsByTask[ciu.taskId] = (state.ciu.cancelledContinuationsByTask[ciu.taskId] ?? 0) + 1;
        }
        resolve();
      });
    });
  }
  if (response.destroyed || response.writableEnded) return;

  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  response.flushHeaders?.();
  response.write(': phase3 deterministic local provider\n\n');
  if (shouldRunToolRound) {
    if (knowledge) {
      const targets = [knowledge.roadmapPath, knowledge.historyPath];
      state.knowledge.readCalls.push(...targets);
      streamChunk(response, id, created, [{
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: targets.map((filePath, index) => ({
            index,
            id: `call-knowledge-${state.knowledge.readCalls.length}-${index}`,
            type: 'function',
            function: { name: 'read', arguments: JSON.stringify({ path: filePath }) },
          })),
        },
        finish_reason: null,
      }]);
      streamChunk(response, id, created, [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
      state.toolCalls += targets.length;
      state.lastRoundHasPriorToolResult = hasPriorToolResult;
      response.write('data: [DONE]\n\n');
      response.end();
      state.completions += 1;
      return;
    }
    const status = ciu
      ? ciu.continuation ? 'completed' : 'pending'
      : todoStatus === 'in_progress' ? 'completed' : 'in_progress';
    if (ciu) {
      state.ciu.todoStatusesByTask[ciu.taskId] ??= [];
      state.ciu.todoStatusesByTask[ciu.taskId].push(status);
    }
    const args = JSON.stringify({
      todos: [{ content: ciu ? `ciu-${ciu.taskId}-checkpoint` : tree ? `phase4b2-${tree}-private-progress` : 'phase3-A-private-progress', status }],
    });
    streamChunk(response, id, created, [{
      index: 0,
      delta: {
        role: 'assistant',
        tool_calls: [{
          index: 0,
          id: `call-phase3-${state.toolCalls + 1}`,
          type: 'function',
          function: { name: 'todowrite', arguments: args },
        }],
      },
      finish_reason: null,
    }]);
    streamChunk(response, id, created, [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
    state.toolCalls += 1;
  } else {
    const text = knowledge
      ? `KNOWLEDGE_PROJECT_DONE roadmap=${state.knowledge.evidence.roadmap} history=${state.knowledge.evidence.history}.`
      : ciu ? `CIU_${ciu.taskId}_${ciu.continuation ? 'CONTINUATION' : 'INITIAL'}_DONE — resposta determinística do mock local.`
      : tree ? `PHASE4B2_TREE_${tree}_DONE — resposta determinística do mock local.`
      : 'PHASE3_A_DONE — resultado determinístico do provedor local.';
    const streamDelay = state.streamDelays.shift() ?? 0;
    streamChunk(response, id, created, [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]);
    const splitAt = Math.max(1, Math.floor(text.length / 2));
    streamChunk(response, id, created, [{ index: 0, delta: { content: text.slice(0, splitAt) }, finish_reason: null }]);
    if (streamDelay > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, streamDelay);
        response.once('close', () => { clearTimeout(timer); resolve(); });
      });
      if (response.destroyed || response.writableEnded) return;
    }
    streamChunk(response, id, created, [{ index: 0, delta: { content: text.slice(splitAt) }, finish_reason: null }]);
    streamChunk(response, id, created, [{ index: 0, delta: {}, finish_reason: 'stop' }]);
    state.terminalResponses += 1;
    if (knowledge) state.knowledge.finalResponses += 1;
    if (ciu) state.ciu.terminalResponsesByTask[ciu.taskId] = (state.ciu.terminalResponsesByTask[ciu.taskId] ?? 0) + 1;
    if (tree) state.phase4b2.completionsByTree[tree] = (state.phase4b2.completionsByTree[tree] ?? 0) + 1;
  }
  state.lastRoundHasPriorToolResult = hasPriorToolResult;
  response.write('data: [DONE]\n\n');
  response.end();
  state.completions += 1;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${HOST}:${PORT}`);
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    });
    response.end();
    return;
  }
  if (request.method === 'GET' && url.pathname === '/__control/status') {
    sendJson(response, 200, {
      ...state,
      openResponses: state.openResponses.size,
      phase4b2: {
        progressByTree: state.phase4b2.progressByTree,
        completionsByTree: state.phase4b2.completionsByTree,
        cancellationsByTree: state.phase4b2.cancellationsByTree,
        pendingTrees: Object.keys(state.phase4b2.pendingByTree),
      },
      ciu: state.ciu,
      knowledge: state.knowledge,
      provider: 'loopback-deterministic-mock',
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__control/phase4b2/release') {
    const body = await readJson(request).catch(() => null);
    const tree = body?.tree;
    const release = tree === 'A' || tree === 'B' ? state.phase4b2.pendingByTree[tree] : null;
    if (!release) {
      sendJson(response, 409, { error: 'No held Phase 4B.2 response for that worktree.' });
      return;
    }
    release();
    sendJson(response, 200, { released: tree });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__control/delay') {
    const body = await readJson(request).catch(() => null);
    if (!body || !Number.isSafeInteger(body.delayMs) || body.delayMs < 0 || body.delayMs > 60_000) {
      sendJson(response, 400, { error: 'delayMs must be an integer from 0 through 60000' });
      return;
    }
    state.delays.push(body.delayMs);
    sendJson(response, 200, { queued: state.delays.length });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__control/stream-delay') {
    const body = await readJson(request).catch(() => null);
    if (!body || !Number.isSafeInteger(body.delayMs) || body.delayMs < 0 || body.delayMs > 10_000) {
      sendJson(response, 400, { error: 'delayMs must be an integer from 0 through 10000' });
      return;
    }
    state.streamDelays.push(body.delayMs);
    sendJson(response, 200, { queued: state.streamDelays.length });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__control/fail-next') {
    const body = await readJson(request).catch(() => null);
    if (!body || !Number.isSafeInteger(body.count) || body.count < 1 || body.count > 5) {
      sendJson(response, 400, { error: 'count must be an integer from 1 through 5' });
      return;
    }
    state.failuresQueued += body.count;
    sendJson(response, 200, { queued: state.failuresQueued });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__control/clear-failures') {
    const cleared = state.failuresQueued;
    state.failuresQueued = 0;
    sendJson(response, 200, { cleared });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/models') {
    sendJson(response, 200, {
      object: 'list',
      data: [{ id: MODEL_ID, object: 'model', created: 0, owned_by: 'normandy-phase3-local' }],
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
    state.requests += 1;
    state.activeRequests += 1;
    state.peakActiveRequests = Math.max(state.peakActiveRequests, state.activeRequests);
    const body = await readJson(request).catch(() => null);
    if (!body) {
      state.activeRequests -= 1;
      sendJson(response, 400, { error: { message: 'invalid request body' } });
      return;
    }
    const lastUserMessage = [...(Array.isArray(body.messages) ? body.messages : [])].reverse().find((message) => message?.role === 'user');
    const userText = typeof lastUserMessage?.content === 'string'
      ? lastUserMessage.content
      : Array.isArray(lastUserMessage?.content) ? lastUserMessage.content.map((part) => part?.text ?? '').join(' ') : '';
    state.requestHistory.push({
      requestNumber: state.requests,
      model: typeof body.model === 'string' ? body.model : null,
      userText: userText.slice(0, 512),
      tree: phase4b2Tree(body),
      at: Date.now(),
    });
    if (state.requestHistory.length > 256) state.requestHistory.shift();
    if (state.failuresQueued > 0) {
      state.failuresQueued -= 1;
      state.lastFailure = 'fixture provider failure requested by the isolated Phase 3 test';
      state.activeRequests -= 1;
      sendJson(response, 400, { error: { message: 'PHASE3_FIXTURE_FAILURE' } });
      return;
    }
    await sendStream(response, body).catch(() => undefined);
    state.activeRequests = Math.max(0, state.activeRequests - 1);
    return;
  }
  sendJson(response, 404, { error: { message: 'not found' } });
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`phase3 mock ready at http://${HOST}:${PORT}\n`);
});

function shutdown() {
  for (const entry of state.openResponses) {
    clearTimeout(entry.timer);
    if (!entry.response.writableEnded) entry.response.destroy();
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1_000).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
