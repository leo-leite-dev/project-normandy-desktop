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
  delays: [],
  openResponses: new Set(),
  lastToolNames: [],
  lastRoundHasTodoTool: false,
  lastRoundHasPriorToolResult: false,
};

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
  const id = `chatcmpl-phase3-${state.completions + 1}`;
  const created = Math.floor(Date.now() / 1000);
  const hasPriorToolResult = isToolRound(body);
  const todoStatus = lastTodoStatus(body);
  const toolRound = hasTodoTool(body) && todoStatus !== 'completed';
  const delayMs = toolRound ? 0 : state.delays.shift() ?? 12_000;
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
  if (toolRound) {
    const status = todoStatus === 'in_progress' ? 'completed' : 'in_progress';
    const args = JSON.stringify({
      todos: [{ content: 'phase3-A-private-progress', status }],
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
    const text = 'PHASE3_A_DONE — resultado determinístico do provedor local.';
    streamChunk(response, id, created, [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]);
    streamChunk(response, id, created, [{ index: 0, delta: { content: text }, finish_reason: null }]);
    streamChunk(response, id, created, [{ index: 0, delta: {}, finish_reason: 'stop' }]);
    state.terminalResponses += 1;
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
      provider: 'loopback-deterministic-mock',
    });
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
