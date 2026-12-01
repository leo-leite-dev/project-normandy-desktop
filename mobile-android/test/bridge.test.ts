import assert from 'node:assert/strict';
import test from 'node:test';
import { createBridgeClient, modelSelectionForExistingConversation, pairingFailureMessage, reconcileChatDelivery, resolveGpt6LunaDefaultModel } from '../src/bridge.ts';

test('rejeita sessão nativa expirada em vez de declarar autenticação ativa', async () => {
  const client = createBridgeClient({
    pair: async () => ({ paired: true, deviceId: 'a'.repeat(22), expiresAtUnixMs: Date.now() + 60_000 }),
    health: async () => ({ authState: 'unpaired', authenticated: false, healthy: false, apiVersion: 1 }),
    catalog: async () => ({ targets: [] }), context: async () => ({}), select: async () => ({}), disconnect: async () => ({ disconnected: true }),
  });
  assert.deepEqual(await client.health(), { authState: 'unpaired', authenticated: false, healthy: false });
});

test('valida identidade recebida no pareamento', async () => {
  const client = createBridgeClient({
    pair: async () => ({ paired: true, deviceId: 'invalid', expiresAtUnixMs: Date.now() + 60_000 }),
    health: async () => ({}), catalog: async () => ({ targets: [] }), context: async () => ({}), select: async () => ({}), disconnect: async () => ({ disconnected: true }),
  });
  await assert.rejects(client.pair(`https://normandy.tailnet.ts.net/pair#bootstrap=${'b'.repeat(43)}`), /não confirmou/);
});

test('persiste identidade do recibo antes do POST e recupera apenas metadados por conversa', async () => {
  const requestId = 'b3df25a0-fc30-4f77-a9ad-a19629f0cae2';
  const context = {
    contextRevision: 4, instance: 'project', projectId: '11111111-1111-4111-8111-111111111111',
    worktreeId: '22222222-2222-4222-8222-222222222222', sessionId: 'ses_qa_mobile',
    projectLabel: 'QA', worktreeLabel: 'mobile', sessionTitle: 'Teste',
    modelProviderId: 'test-provider', modelId: 'test-model', modelVariant: null,
    modelLabel: 'Test Provider/Test Model', canSubmit: true, blockedReason: null,
  } as const;
  const target = {
    instance: context.instance, projectId: context.projectId, worktreeId: context.worktreeId,
    sessionId: context.sessionId, modelProviderId: context.modelProviderId,
    modelId: context.modelId, modelVariant: context.modelVariant,
  };
  const events: string[] = [];
  let persisted: unknown;
  const client = createBridgeClient({
    pair: async () => ({}), health: async () => ({}), catalog: async () => ({ targets: [], models: [] }),
    context: async () => ({}), history: async () => ({}), select: async () => ({}),
    createSession: async () => ({}), deleteSession: async () => ({}), messageStatus: async () => ({}),
    savePendingRequest: async (input) => {
      events.push('persist');
      persisted = input;
      return { saved: true };
    },
    pendingRequests: async () => ({ requests: [persisted] }),
    clearPendingRequest: async () => ({ cleared: true }),
    submitMessage: async (input) => {
      events.push('submit');
      return { requestId, status: 'queued', error: null, contextRevision: 4, target, openCodeRequestId: null };
    },
    disconnect: async () => ({ disconnected: true }),
  });

  const receipt = await client.submitMessage(requestId, 'Conteúdo não deve ser persistido.', context);
  assert.deepEqual(events, ['persist', 'submit']);
  assert.deepEqual(await client.pendingRequests(), [{ requestId, contextRevision: 4, target }]);
  assert.equal(JSON.stringify(persisted).includes('Conteúdo não deve ser persistido.'), false);
  assert.equal(receipt.status, 'queued');
});

test('reconcilia mensagens sem recibo como desconhecidas e distingue execução de resposta concluída', () => {
  const messages = [
    { id: 'msg_old', sessionId: 'ses_qa_mobile', role: 'user', text: 'pergunta anterior', createdAt: 1, deliveryStatus: null, deliveryError: null },
    { id: 'msg_answer', sessionId: 'ses_qa_mobile', role: 'assistant', text: 'resposta', createdAt: 2, deliveryStatus: null, deliveryError: null },
    { id: 'msg_a', sessionId: 'ses_qa_mobile', role: 'user', text: 'mensagem A', createdAt: 3, deliveryStatus: null, deliveryError: null },
  ] as const;
  assert.equal(reconcileChatDelivery([...messages], false)[2].deliveryStatus, 'unknown');
  assert.equal(reconcileChatDelivery([...messages], true)[2].deliveryStatus, 'executing');
  assert.equal(reconcileChatDelivery([...messages], null)[0].deliveryStatus, null);
  const twoUnanswered = reconcileChatDelivery([
    { ...messages[0], deliveryStatus: null, deliveryError: null },
    { ...messages[2], id: 'msg_a2', deliveryStatus: null, deliveryError: null },
  ], false);
  assert.deepEqual(twoUnanswered.map((message) => message.deliveryStatus), ['unknown', 'unknown']);
});

test('adota GPT-6 Luna Medium somente por correspondência única no catálogo autenticado do worktree', () => {
  const options = [
    { projectId: 'p1', worktreeId: 'w1', providerId: 'provider-from-catalog', providerLabel: 'OpenAI', modelId: 'model-from-catalog', modelLabel: 'GPT-6 Luna', variants: ['medium'] },
    { projectId: 'p1', worktreeId: 'w2', providerId: 'other-provider', providerLabel: 'Other', modelId: 'model-from-catalog', modelLabel: 'GPT-6 Luna', variants: ['medium'] },
  ];
  assert.deepEqual(resolveGpt6LunaDefaultModel(options, 'p1', 'w1'), {
    selection: { providerId: 'provider-from-catalog', modelId: 'model-from-catalog', variant: 'medium' },
    warning: null,
  });
  assert.deepEqual(resolveGpt6LunaDefaultModel(options, 'p1', 'missing-worktree'), {
    selection: null, warning: 'unavailable',
  });
  assert.deepEqual(resolveGpt6LunaDefaultModel([
    ...options,
    { ...options[0], providerId: 'duplicate-provider' },
  ], 'p1', 'w1'), { selection: null, warning: 'ambiguous' });
});

test('não aplica o padrão automático a conversas existentes e preserva escolhas manuais por sessão', () => {
  const published = { providerId: 'provider-from-catalog', modelId: 'model-from-catalog', variant: 'low' };
  const manual = { providerId: 'manual-provider', modelId: 'manual-model', variant: 'high' };
  const target = {
    modelProviderId: published.providerId,
    modelId: published.modelId,
    modelVariant: published.variant,
  };
  assert.deepEqual(modelSelectionForExistingConversation(target, false,
    { providerId: 'automatic-default', modelId: 'gpt-6-luna', variant: 'medium' }, false, null), published);
  assert.deepEqual(modelSelectionForExistingConversation(target, true, manual, false, null), manual);
  assert.deepEqual(modelSelectionForExistingConversation(target, false, null, true, manual), manual);
  assert.equal(modelSelectionForExistingConversation(target, false, null, true, null), null);
});

test('encaminha o convite validado ao plugin nativo sem transformá-lo nem copiá-lo ao resultado', async () => {
  const invitationUrl = `https://normandy.tailnet.ts.net/pair#bootstrap=${'c'.repeat(43)}`;
  const expiresAtUnixMs = Date.now() + 60_000;
  let nativeInput: string | undefined;
  const client = createBridgeClient({
    pair: async ({ invitationUrl: value }) => {
      nativeInput = value;
      return { paired: true, deviceId: 'a'.repeat(22), expiresAtUnixMs };
    },
    health: async () => ({}), catalog: async () => ({ targets: [] }), context: async () => ({}),
    select: async () => ({}), disconnect: async () => ({ disconnected: true }),
  });
  const result = await client.pair(invitationUrl);
  assert.equal(nativeInput, invitationUrl);
  assert.deepEqual(result, { paired: true, deviceId: 'a'.repeat(22), expiresAtUnixMs });
  assert.equal(JSON.stringify(result).includes('c'.repeat(43)), false);
});

test('mostra o bloqueio real do limite de celulares sem exibir erro/convite cru', () => {
  assert.match(pairingFailureMessage({ code: 'PAIR_HTTP_409', message: 'private bootstrap token' }), /limite de celulares pareados/i);
  assert.match(pairingFailureMessage({ code: 'PAIR_HTTP_401', message: 'private bootstrap token' }), /expirou|já foi usado|inválido/i);
  assert.match(pairingFailureMessage({ code: 'PAIR_HTTP_418', message: 'private bootstrap token' }), /HTTP 418/);
  assert.doesNotMatch(pairingFailureMessage({ code: 'PAIR_HTTP_409', message: 'private bootstrap token' }), /private bootstrap token/);
});

test('mostra somente o hostname resolvido como falho, sem incluir fragmento do QR', () => {
  const message = pairingFailureMessage({ code: 'PAIR_HOST', message: 'DNS failure' }, 'leoker.tail456274.ts.net');
  assert.match(message, /leoker\.tail456274\.ts\.net/);
  assert.match(message, /DNS Android não resolveu/);
  assert.doesNotMatch(message, /bootstrap|private|token/i);
});

test('valida e encaminha o modelo/variant explícito ao endpoint nativo de criação de sessão', async () => {
  const projectId = '11111111-1111-4111-8111-111111111111';
  const worktreeId = '22222222-2222-4222-8222-222222222222';
  const model = { providerId: 'test-provider', modelId: 'test-model', variant: 'high' };
  let nativeInput: unknown;
  const client = createBridgeClient({
    pair: async () => ({}), health: async () => ({}), catalog: async () => ({ targets: [], models: [] }),
    context: async () => ({}), history: async () => ({}), select: async () => ({}), submitMessage: async () => ({}),
    messageStatus: async () => ({}), disconnect: async () => ({}),
    createSession: async (input) => {
      nativeInput = input;
      return {
        contextRevision: 4, instance: 'project', projectId, worktreeId, sessionId: 'ses_mobile_created',
        projectLabel: 'Projeto QA', worktreeLabel: 'qa', sessionTitle: 'Conversa QA',
        modelProviderId: model.providerId, modelId: model.modelId, modelVariant: model.variant,
        modelLabel: 'Test Provider/Test Model', canSubmit: true, blockedReason: null,
      };
    },
  });

  const selected = await client.createSession(projectId, worktreeId, 'Conversa QA', model);
  assert.deepEqual(nativeInput, { projectId, worktreeId, title: 'Conversa QA', model });
  assert.equal(selected.sessionId, 'ses_mobile_created');
  assert.equal(selected.modelVariant, 'high');
  await assert.rejects(client.createSession(projectId, worktreeId, 'x'.repeat(161), model), /não passou na validação/);
});

test('vincula exclusão ao ProjectId, WorktreeId e SessionId exatos confirmados pelo Desktop', async () => {
  const target = {
    projectId: '11111111-1111-4111-8111-111111111111',
    worktreeId: '22222222-2222-4222-8222-222222222222',
    sessionId: 'ses_disposable_qa',
    projectLabel: 'QA', worktreeLabel: 'mobile', sessionTitle: 'Descartável',
    modelProviderId: null, modelId: null, modelVariant: null, modelLabel: null,
  };
  let nativeInput: unknown;
  const client = createBridgeClient({
    pair: async () => ({}), health: async () => ({}), catalog: async () => ({ targets: [], models: [] }),
    context: async () => ({}), history: async () => ({}), select: async () => ({}), createSession: async () => ({}),
    submitMessage: async () => ({}), messageStatus: async () => ({}), disconnect: async () => ({}),
    deleteSession: async (input) => {
      nativeInput = input;
      return { deleted: true, ...input };
    },
  });

  await client.deleteSession(target);
  assert.deepEqual(nativeInput, {
    projectId: target.projectId, worktreeId: target.worktreeId, sessionId: target.sessionId,
  });

  const wrongConfirmation = createBridgeClient({
    pair: async () => ({}), health: async () => ({}), catalog: async () => ({ targets: [], models: [] }),
    context: async () => ({}), history: async () => ({}), select: async () => ({}), createSession: async () => ({}),
    submitMessage: async () => ({}), messageStatus: async () => ({}), disconnect: async () => ({}),
    deleteSession: async () => ({ deleted: true, projectId: target.projectId, worktreeId: 'other-worktree', sessionId: target.sessionId }),
  });
  await assert.rejects(wrongConfirmation.deleteSession(target), /não confirmou a exclusão/);
  await assert.rejects(client.deleteSession({ ...target, sessionId: null }), /identidade exata/);
});
