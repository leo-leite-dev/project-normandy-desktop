import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBridgeClient,
  groupCatalogWorktrees,
  groupCatalogTargets,
  parseChatHistory,
  parseCatalog,
  parseMobileCatalog,
  parseContext,
  parseInvitationUrl,
} from '../../../src/bridge.ts';

const invitedUrl = `https://normandy.tailnet.ts.net/pair#bootstrap=${'a'.repeat(43)}`;

test('aceita convite HTTPS sem entregar segredo de sessão ao cliente', () => {
  assert.deepEqual(parseInvitationUrl(invitedUrl), {
    origin: 'https://normandy.tailnet.ts.net',
    bootstrap: 'a'.repeat(43),
  });
  assert.throws(() => parseInvitationUrl(`http://normandy.tailnet.ts.net/pair#bootstrap=${'a'.repeat(43)}`));
  assert.throws(() => parseInvitationUrl(`https://normandy.tailnet.ts.net/pair?token=x#bootstrap=${'a'.repeat(43)}`));
});

test('valida e agrupa destinos pela chave composta de projeto, worktree e sessão', () => {
  const catalog = parseCatalog({ targets: [
    { projectId: 'p1', worktreeId: 'w1', sessionId: null, projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: null, modelLabel: null },
    { projectId: 'p1', worktreeId: 'w1', sessionId: 's1', projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: 'Chat A', modelLabel: 'Modelo X' },
    { projectId: 'p1', worktreeId: 'w1', sessionId: 's2', projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: 'Chat A2', modelLabel: 'Modelo X' },
    { projectId: 'p1', worktreeId: 'w2', sessionId: 's1', projectLabel: 'Projeto', worktreeLabel: 'qa', sessionTitle: 'Chat B', modelLabel: null },
    { projectId: 'p2', worktreeId: 'w1', sessionId: 's1', projectLabel: 'Outro', worktreeLabel: null, sessionTitle: 'Chat C', modelLabel: null },
  ] });
  const grouped = groupCatalogTargets(catalog);
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0]?.targets.map(({ worktreeId, sessionId }) => [worktreeId, sessionId]), [['w1', null], ['w1', 's1'], ['w1', 's2'], ['w2', 's1']]);
  const worktreeGroups = groupCatalogWorktrees(catalog);
  assert.equal(worktreeGroups[0]?.worktrees[0]?.selectionTarget?.sessionId, null);
  assert.deepEqual(worktreeGroups[0]?.worktrees[0]?.conversations.map(({ sessionId }) => sessionId), ['s1', 's2']);
  assert.throws(() => parseCatalog({ targets: [catalog[0], catalog[0]] }), /repetidos/);
  assert.throws(() => parseCatalog({ targets: [{ ...catalog[0], projectId: '../outside' }] }));
});

test('valida histórico real pela sessão selecionada e rejeita mensagens associadas a outra conversa', () => {
  const history = parseChatHistory({
    sessionId: 'ses_real_history',
    messages: [{
      id: 'msg_real_history', sessionId: 'ses_real_history', role: 'assistant',
      text: 'Texto público retornado pelo OpenCode', createdAt: 1_900_000_000_000,
    }],
    hasMore: false,
  }, 'ses_real_history');
  assert.equal(history.messages[0]?.text, 'Texto público retornado pelo OpenCode');
  assert.equal(history.messages[0]?.role, 'assistant');
  const execution = parseChatHistory({
    sessionId: 'ses_real_history', sessionActive: true, hasMore: false,
    messages: [{
      id: 'msg_executing', sessionId: 'ses_real_history', role: 'user', text: 'A', createdAt: 1,
      deliveryStatus: 'executing', deliveryError: null,
    }],
  }, 'ses_real_history');
  assert.equal(execution.sessionActive, true);
  assert.equal(execution.messages[0]?.deliveryStatus, 'executing');
  assert.equal(execution.messages[0]?.deliveryError, null);
  assert.throws(() => parseChatHistory({
    sessionId: 'ses_other', messages: [], hasMore: false,
  }, 'ses_real_history'), /não corresponde/);
  assert.throws(() => parseChatHistory({
    sessionId: 'ses_real_history',
    messages: [{
      id: 'msg_wrong_session', sessionId: 'ses_other', role: 'user', text: 'x', createdAt: null,
    }],
    hasMore: false,
  }, 'ses_real_history'), /não passou na validação/);
});

test('valida catálogo de modelos e variants mantendo os identificadores OpenCode originais', () => {
  const catalog = parseMobileCatalog({
    targets: [{
      projectId: 'p1', worktreeId: 'w1', sessionId: null,
      projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: null,
      modelProviderId: null, modelId: null, modelVariant: null, modelLabel: null,
    }],
    models: [{
      projectId: 'p1', worktreeId: 'w1', providerId: 'provider.name', providerLabel: 'Provider',
      modelId: 'family/model-v2', modelLabel: 'Model v2', variants: ['reasoning.high'],
    }],
  });
  assert.equal(catalog.models[0]?.providerId, 'provider.name');
  assert.equal(catalog.models[0]?.modelId, 'family/model-v2');
  assert.deepEqual(catalog.models[0]?.variants, ['reasoning.high']);
  assert.throws(() => parseMobileCatalog({ targets: [], models: [{
    projectId: 'p1', worktreeId: 'w1', providerId: 'provider', providerLabel: 'Provider',
    modelId: 'model', modelLabel: 'Model', variants: ['high', 'high'],
  }] }), /duplicados/);
});

test('bloqueia resposta de seleção associada a outro destino', async () => {
  const target = parseCatalog({ targets: [
    { projectId: 'p1', worktreeId: 'w1', sessionId: 's1', projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: 'Chat', modelLabel: 'Modelo' },
  ] })[0]!;
  const client = createBridgeClient({
    pair: async () => ({}), health: async () => ({}), catalog: async () => ({ targets: [] }),
    context: async () => ({}), select: async () => ({
      contextRevision: 2, instance: 'project', projectId: 'p1', worktreeId: 'w2', sessionId: 's1',
      projectLabel: 'Projeto', worktreeLabel: 'qa', sessionTitle: 'Outra sessão',
      modelProviderId: 'fixture-provider', modelId: 'fixture-model', modelVariant: null, modelLabel: 'Modelo',
      canSubmit: true, blockedReason: null,
    }), disconnect: async () => ({ disconnected: true }),
  });
  await assert.rejects(client.select(target), /retornou outro destino/);
});

test('seleciona um projeto/worktree sem inventar sessão e mantém envio bloqueado', async () => {
  const target = parseCatalog({ targets: [
    { projectId: 'p1', worktreeId: 'w1', sessionId: null, projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: null, modelLabel: null },
  ] })[0]!;
  let selectedInput: unknown;
  const client = createBridgeClient({
    pair: async () => ({}), health: async () => ({}), catalog: async () => ({ targets: [] }),
    context: async () => ({}), select: async (input) => {
      selectedInput = input;
      return {
        contextRevision: 2, instance: 'project', projectId: 'p1', worktreeId: 'w1', sessionId: null,
        projectLabel: 'Projeto', worktreeLabel: 'main', sessionTitle: null,
        modelProviderId: null, modelId: null, modelVariant: null, modelLabel: null,
        canSubmit: false, blockedReason: 'Nenhuma conversa real está disponível nesta worktree.',
      };
    }, disconnect: async () => ({ disconnected: true }),
  });

  const selected = await client.select(target);
  assert.deepEqual(selectedInput, { projectId: 'p1', worktreeId: 'w1', sessionId: null, model: null });
  assert.equal(selected.sessionId, null);
  assert.equal(selected.canSubmit, false);
});

test('rejeita contexto de projeto enviável sem identidade completa', () => {
  assert.throws(() => parseContext({
    contextRevision: 1, instance: 'project', projectId: 'p', worktreeId: null, sessionId: 's',
    projectLabel: 'Projeto', worktreeLabel: null, sessionTitle: 'Chat', modelProviderId: null,
    modelId: null, modelVariant: null, modelLabel: 'Modelo',
    canSubmit: true, blockedReason: null,
  }));
});
