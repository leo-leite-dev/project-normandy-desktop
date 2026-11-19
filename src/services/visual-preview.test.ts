import { describe, expect, it } from 'vitest';
import { isApprovalBypassRequest, isCurrentVisualPreviewContext, requiresVisualPreview, requestTextForWorkMode, upsertVisualPreviewActivity, visualDevelopmentContext, visualLoopbackOriginFromPrompt, visualPageTargetIsClear, visualPreviewActivity, visualPreviewAssistantReply, visualRouteNeedsConcreteUrl, visualScreenshotDate, visualScreenshotPage, visualScreenshotRoute, visualTargetRouteError, visualTaskAttachments } from './visual-preview';
import { selectVisualAssetsForExport, visualAssetProjectInstruction } from './visual-asset-intent';

describe('seleção explícita do modo de execução visual', () => {
  it('envia Mudar visual diretamente para a worktree sem staging ou aprovação', () => {
    expect(requiresVisualPreview('general')).toBe(false);
    expect(requiresVisualPreview('visual_analysis')).toBe(false);
    expect(requiresVisualPreview('visual')).toBe(false);
    expect(requiresVisualPreview('general')).toBe(false);
    expect(requestTextForWorkMode('visual_analysis', 'Descreva a imagem.')).toContain('Não implemente alterações, não modifique arquivos e não execute comandos ou ferramentas');
    expect(requestTextForWorkMode('visual_analysis', 'Descreva a imagem.')).toContain('Solicitação do usuário: Descreva a imagem.');
    expect(requestTextForWorkMode('visual', 'Mude o layout.')).toContain('implemente diretamente na worktree');
    expect(requestTextForWorkMode('visual', 'Mude o layout.')).toContain('Não crie staging nem aguarde aprovação');
    expect(requestTextForWorkMode('visual', 'Use o anexo como background.')).toContain('use como referência visual os que não forem solicitados como assets reais');
    expect(requestTextForWorkMode('visual', 'Use o anexo como background.')).not.toContain('todos os anexos como referências multimodais');
    expect(requestTextForWorkMode('general', 'Olá.')).toBe('Olá.');
  });

  it('isola a prévia pelo token da tarefa do projeto/sessão', () => {
    expect(isCurrentVisualPreviewContext('visual-task-1', 'visual-task-1')).toBe(true);
    expect(isCurrentVisualPreviewContext('visual-task-another', 'visual-task-1')).toBe(false);
    expect(isCurrentVisualPreviewContext(null, 'visual-task-1')).toBe(false);
  });

  it('continua exigindo o botão de aprovação da prévia em vez de consentimento no chat', () => {
    expect(isApprovalBypassRequest('Pode aplicar a prévia aprovada?')).toBe(true);
    expect(isApprovalBypassRequest('Reconecte o servidor local do projeto de teste.')).toBe(false);
  });

  it('mantém a resposta pública no chat mesmo quando a screenshot da prévia falha', () => {
    const reply = visualPreviewAssistantReply({
      previewId: 'vp-failed-capture', projectId: 'a'.repeat(64), directory: 'C:/work/site', sessionId: 'ses_visual', contextSessionId: 'visual-task-1',
      responseText: 'Atualizei o cartão principal e mantive as cores solicitadas.', changes: [], changesError: null, generatedAt: 1,
      screenshotDataUrl: '', screenshotKind: 'unavailable', screenshotError: 'vite-error-overlay presente', applied: false, appliedAt: null,
    }, 'ses_source', '10:20', 2);
    expect(reply).toMatchObject({ role: 'assistant', sessionId: 'ses_source', text: 'Atualizei o cartão principal e mantive as cores solicitadas.' });
    expect(visualPreviewAssistantReply({
      previewId: 'vp-empty', projectId: 'a'.repeat(64), directory: 'C:/work/site', sessionId: 'ses_visual', contextSessionId: 'visual-task-1',
      responseText: '  ', changes: [], changesError: null, generatedAt: 1, screenshotDataUrl: '', screenshotKind: 'unavailable', screenshotError: 'capture failed', applied: false, appliedAt: null,
    }, 'ses_source', '10:20', 2)).toBeNull();
  });

  it('preserva a referência original durante ajustes da mesma tarefa, mas não a reutiliza em uma tarefa nova', () => {
    const original = { id: 'asset-a', assetId: 'a'.repeat(64), filename: 'ref.png', mime: 'image/png', size: 10, dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const, referenceLabel: 'Layout geral' };
    const duplicate = { ...original, id: 'second-attachment' };
    const incoming = { id: 'asset-b', assetId: 'b'.repeat(64), filename: 'extra.png', mime: 'image/png', size: 12, dataUrl: 'data:image/png;base64,BBBB', role: 'reference' as const, usage: 'visual_reference' as const, referenceLabel: 'Menu' };
    expect(visualTaskAttachments([duplicate, incoming], [original], true).map((item) => [item.assetId, item.referenceLabel])).toEqual([['a'.repeat(64), 'Layout geral'], ['b'.repeat(64), 'Menu']]);
    expect(visualTaskAttachments([incoming], [original], false)).toEqual([incoming]);
  });

  it('faz a escolha visual atual prevalecer sobre a mesma imagem da tarefa anterior', () => {
    const previous = { id: 'asset-x', assetId: 'f'.repeat(64), filename: 'same.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const, visualAssetIntent: 'visual_reference' as const };
    const current = { ...previous, visualAssetIntent: 'use_in_project' as const };
    expect(visualTaskAttachments([current], [previous], true)).toEqual([current]);
  });

  it('atualiza uma única atividade durante o envio e conserva seu horário inicial', () => {
    const started = visualPreviewActivity('ses_visual', 'submit-1', 'running', 'Mudar visual · preparando', 'Prompt em staging.', 10);
    const accepted = visualPreviewActivity('ses_visual', 'submit-1', 'running', 'Mudar visual · executando', 'OpenCode aceitou o prompt.', 20);
    const completed = visualPreviewActivity('ses_visual', 'submit-1', 'completed', 'Mudar visual · prévia pronta', 'Screenshot real capturada.', 30);
    const updated = upsertVisualPreviewActivity(upsertVisualPreviewActivity([started], accepted), completed);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ id: started.id, status: 'completed', timestamp: 10, updatedAt: 30, detail: 'Screenshot real capturada.' });
  });

  it('exige uma rota ou página nomeada antes de entrar no fluxo de implementação visual', () => {
    expect(visualPageTargetIsClear('Altere o visual da página /conta/perfil.')).toBe(true);
    expect(visualPageTargetIsClear('Ajuste a tela de login para a referência.')).toBe(true);
    expect(visualPageTargetIsClear('Altere o visual desta página.')).toBe(false);
    expect(visualPageTargetIsClear('Altere o visual da página que está aberta.')).toBe(false);
    expect(visualPageTargetIsClear('Deixe o site mais moderno.')).toBe(false);
  });

  it('deriva a rota e o diretório de screenshots sem exigir rota exata', () => {
    expect(visualScreenshotRoute('Ajuste a tela de login.')).toBe('/login');
    expect(visualScreenshotRoute('Altere /conta/perfil para a referência.')).toBe('/conta/perfil');
    expect(visualScreenshotPage('Ajuste a tela de login.')).toBe('login');
    expect(visualScreenshotPage('http://localhost:4173/pedidos/42?aba=itens')).toBe('42');
    expect(visualScreenshotRoute('Altere http://localhost:3000/dj/painel/salas/58e64393-589c-403f-852c-ed920d695adc.'))
      .toBe('/dj/painel/salas/58e64393-589c-403f-852c-ed920d695adc');
    expect(visualRouteNeedsConcreteUrl('Altere http://localhost:3000/dj/painel/salas/58e64393-589c-403f-852c-ed920d695adc.')).toBe(false);
    expect(visualScreenshotDate(new Date('2026-11-07T13:14:15.000Z'))).toBe('2026-11-07T13-14-15');
    expect(visualScreenshotRoute('Ajuste a tela de faturamento corporativo.')).toBe('/faturamento-corporativo');
    expect(visualRouteNeedsConcreteUrl('Ajuste a tela de pedidos/[orderId].')).toBe(true);
    expect(visualRouteNeedsConcreteUrl('Ajuste a tela de faturamento corporativo.')).toBe(false);
    expect(visualRouteNeedsConcreteUrl('Melhore o visual atual.')).toBe(true);
  });

  it('inclui automaticamente o servidor e a rota selecionados no contexto do agente', () => {
    const context = visualDevelopmentContext('C:/repo-worktrees/feature', 'C:/repo-worktrees/feature/app', {
      state: 'running', url: 'http://127.0.0.1:8788/', worktreePath: 'C:/repo-worktrees/feature',
      scriptName: 'dev', verifiedForWorktree: true, httpStatus: 404, error: null,
    }, '/guest/room?token=private');

    expect(context).toContain('Worktree ativa: C:/repo-worktrees/feature');
    expect(context).toContain('http://127.0.0.1:8788/guest/room');
    expect(context).toContain('não inicie nem escolha outro servidor ou porta');
    expect(context).not.toContain('token=private');
  });

  it('aceita a rota raiz e constrói a URL usando o servidor local selecionado', () => {
    expect(visualTargetRouteError('/')).toBeNull();
    expect(visualTargetRouteError('/login')).toBeNull();
    expect(visualTargetRouteError('login')).not.toBeNull();

    const context = visualDevelopmentContext('C:/repo', 'C:/repo', {
      state: 'running', url: 'http://127.0.0.1:5173/', worktreePath: 'C:/repo',
      scriptName: 'dev', verifiedForWorktree: true, httpStatus: 200, error: null,
    }, '/');

    expect(context).toContain('http://127.0.0.1:5173/');
    expect(context).toContain('- Página/rota alvo: http://127.0.0.1:5173/');
  });

  it('reconhece uma origem localhost explícita sem confundi-la com a rota alvo', () => {
    expect(visualLoopbackOriginFromPrompt('Use http://localhost:3000/dj/painel/salas/abc123 como servidor.'))
      .toEqual({ kind: 'selected', origin: 'http://localhost:3000' });
    expect(visualLoopbackOriginFromPrompt('Compare localhost:3000 e http://localhost:8788'))
      .toEqual({ kind: 'ambiguous' });
    expect(visualLoopbackOriginFromPrompt('Use https://example.com como referência'))
      .toEqual({ kind: 'none' });
  });
});

describe('disponibilização explícita de assets visuais na worktree', () => {
  const reference = (filename: string, assetId: string, referenceLabel?: string, visualAssetIntent: 'visual_reference' | 'use_in_project' = 'visual_reference') => ({
    id: assetId, filename, mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA',
    role: 'reference' as const, usage: 'visual_reference' as const, visualAssetIntent, assetId, referenceLabel,
  });

  it('não copia uma referência visual sem seleção explícita de uso no projeto', () => {
    expect(selectVisualAssetsForExport([reference('logo.png', 'a'.repeat(64))])).toEqual({ kind: 'none' });
  });

  it('seleciona por identidade explícita, não pelo nome, quando duas imagens diferentes estão anexadas', () => {
    const referenceOnly = reference('banner.png', 'a'.repeat(64), 'Logo alvo');
    const projectAsset = reference('banner.png', 'b'.repeat(64), 'Moodboard', 'use_in_project');
    expect(selectVisualAssetsForExport([referenceOnly, projectAsset])).toEqual({ kind: 'selected', attachments: [projectAsset] });
    const selection = selectVisualAssetsForExport([referenceOnly, projectAsset]);
    expect(selection.kind === 'selected' && selection.attachments[0]?.assetId).toBe('b'.repeat(64));
  });

  it('permite várias escolhas explícitas e bloqueia identidades sem SHA-256', () => {
    const first = reference('same.png', 'c'.repeat(64), undefined, 'use_in_project');
    const second = reference('same.png', 'd'.repeat(64), undefined, 'use_in_project');
    expect(selectVisualAssetsForExport([first, second])).toEqual({ kind: 'selected', attachments: [first, second] });
    expect(selectVisualAssetsForExport([{ ...first, assetId: undefined }])).toEqual({ kind: 'missing' });
  });

  it('inclui caminho absoluto, assetId e SHA-256 exatos no bloco a enviar ao agente', () => {
    const chosen = reference('duplicate-name.png', 'e'.repeat(64), undefined, 'use_in_project');
    const block = visualAssetProjectInstruction({
      attachmentId: chosen.id, assetId: chosen.assetId, sha256: chosen.assetId,
      path: 'C:\\worktrees\\feature\\src\\assets\\duplicate-name-e.png', relativePath: 'src/assets/duplicate-name-e.png',
    });
    expect(block).toContain('"assetId":"' + 'e'.repeat(64) + '"');
    expect(block).toContain('"sha256":"' + 'e'.repeat(64) + '"');
    expect(block).toContain('"relativePath":"src/assets/duplicate-name-e.png"');
    expect(block).not.toContain('C:\\\\worktrees');
    expect(block).not.toContain('d'.repeat(64));
  });
});
