import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { openCode } from './opencode';
import { selectVisualAssetsForExport, visualAssetProjectInstruction } from './visual-asset-intent';

afterEach(() => invokeMock.mockReset());

it('transmite o anexo visual, a seleção explícita e o contexto da sessão ao comando de staging', async () => {
  invokeMock.mockResolvedValue({ previewId: 'vp-test' });
  const image = {
    id: 'img-target', filename: 'objetivo.png', mime: 'image/png', size: 4,
    dataUrl: 'data:image/png;base64,AAAA', role: 'target' as const, usage: 'visual_reference' as const,
  };
  await openCode.visualPreviewGenerate('C:/work/youdj', 'visual-task-123', 'Ajuste o layout pelo objetivo anexado.', { providerID: 'provider', modelID: 'model', variant: 'fast' }, [image], null, null, 'visual-submit-test');

  expect(invokeMock).toHaveBeenCalledWith('visual_preview_generate', {
    directory: 'C:/work/youdj', assetDirectory: 'C:/work/youdj', contextSessionId: 'visual-task-123', text: 'Ajuste o layout pelo objetivo anexado.',
    sourceSessionId: null, submissionId: 'visual-submit-test', providerId: 'provider', modelId: 'model', variant: 'fast', attachments: [image], visualAnalysisId: null, projectAssetFiles: [],
  });
});

it('encaminha referências visuais múltiplas, ordenadas e rotuladas como anexos multimodais distintos', async () => {
  const references = [
    { id: 'layout', filename: 'layout.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const, referenceLabel: 'Layout geral' },
    { id: 'menu', filename: 'menu.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,BBBB', role: 'reference' as const, usage: 'visual_reference' as const, referenceLabel: 'Menu' },
  ];
  await openCode.visualPreviewGenerate('C:/work/site', 'visual-task-refs', 'Implemente estas referências.', { providerID: 'vision', modelID: 'vision-model' }, references, 'ses_visual', null, 'visual-submit-refs');
  expect(invokeMock).toHaveBeenCalledWith('visual_preview_generate', expect.objectContaining({
    attachments: references,
    contextSessionId: 'visual-task-refs',
  }));
});

it('repete somente a captura da prévia sem reenviar texto, anexos ou modelo', async () => {
  invokeMock.mockResolvedValue({ previewId: 'vp-retry' });
  await openCode.visualPreviewRetryScreenshot('C:/work/site', 'vp-retry', '/dashboard/login', true);
  expect(invokeMock).toHaveBeenCalledWith('visual_preview_retry_screenshot', {
    directory: 'C:/work/site', previewId: 'vp-retry', route: '/dashboard/login', interactiveAuth: true,
  });
});

it('transmite o ID da análise local ao envio comum e à prévia visual', async () => {
  const image = { id: 'img', filename: 'screen.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null };
  await openCode.send('C:/work/app', 'ses_app', 'Corrija o layout.', { providerID: 'provider', modelID: 'model' }, [image], 'visual-report-123');
  expect(invokeMock).toHaveBeenCalledWith('opencode_auto_send', expect.objectContaining({
    directory: 'C:/work/app', assetDirectory: 'C:/work/app', sessionId: 'ses_app', text: 'Corrija o layout.', attachments: [image], visualAnalysisId: 'visual-report-123',
  }));
  await openCode.visualPreviewGenerate('C:/work/app', 'visual-task-123', 'Corrija o layout.', { providerID: 'provider', modelID: 'model' }, [image], 'ses_app', 'visual-report-123', 'visual-submit-adjustment');
  expect(invokeMock).toHaveBeenLastCalledWith('visual_preview_generate', expect.objectContaining({
    directory: 'C:/work/app', assetDirectory: 'C:/work/app', contextSessionId: 'visual-task-123', sourceSessionId: 'ses_app', submissionId: 'visual-submit-adjustment', visualAnalysisId: 'visual-report-123', attachments: [image],
  }));
});

it('envia a referência visual original pelo envio normal ao OpenCode no modo Analisar visual', async () => {
  const assetId = 'c'.repeat(64);
  const reference = {
    id: 'reference-message-image', filename: 'reference.png', mime: 'image/png', size: 4,
    dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const,
    assetId, assetProfileId: 'project' as const, assetProjectId: 'project-hash', assetScope: 'project:c:\\work\\site',
  };
  await openCode.send('C:/work/site', 'ses_visual_analysis', 'Descreva a composição.', { providerID: 'provider', modelID: 'vision-model' }, [reference]);

  expect(invokeMock).toHaveBeenCalledWith('opencode_auto_send', expect.objectContaining({
    directory: 'C:/work/site', sessionId: 'ses_visual_analysis', providerId: 'provider', modelId: 'vision-model',
    text: 'Descreva a composição.', attachments: [reference],
  }));
});

it('encaminha um asset exato com identidade de biblioteca persistida para o IPC', async () => {
  invokeMock.mockResolvedValue({ previewId: 'vp-exact' });
  const hash = 'a'.repeat(64);
  const attachment = {
    id: 'asset-message-attachment', filename: 'sun.png', mime: 'image/png', size: 5,
    dataUrl: 'data:image/png;base64,AAAAAA==', role: null, assetId: hash,
    assetProfileId: 'project' as const, assetProjectId: 'project-hash', assetScope: 'project:c:\\work\\site', usage: 'exact_asset' as const,
  };
  await openCode.visualPreviewGenerate('C:/work/site', 'visual-task-exact', 'Use a imagem anexada no cabeçalho.', { providerID: 'provider', modelID: 'model' }, [attachment], 'ses_visual_source');

  expect(invokeMock).toHaveBeenCalledWith('visual_preview_generate', expect.objectContaining({
    sourceSessionId: 'ses_visual_source',
    attachments: [attachment],
  }));
});

it('envia ao comando do agente os caminhos absolutos e identidades das imagens explicitamente escolhidas', async () => {
  const reference = {
    id: 'vis-ref', filename: 'banner.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA',
    role: 'reference' as const, usage: 'visual_reference' as const, visualAssetIntent: 'visual_reference' as const,
    assetId: 'a'.repeat(64), assetProfileId: 'project' as const, assetProjectId: 'repo-id', assetScope: 'project:c:\\repo',
  };
  const chosen = {
    ...reference, id: 'project-image', visualAssetIntent: 'use_in_project' as const, assetId: 'b'.repeat(64),
    dataUrl: 'data:image/png;base64,BBBB',
  };
  const chosenSecond = { ...chosen, id: 'project-image-second', filename: 'logo.png', assetId: 'c'.repeat(64), dataUrl: 'data:image/png;base64,CCCC' };
  const selection = selectVisualAssetsForExport([reference, chosen, chosenSecond]);
  expect(selection).toEqual({ kind: 'selected', attachments: [chosen, chosenSecond] });
  if (selection.kind !== 'selected') throw new Error('A escolha explícita não foi encontrada.');
  const exported = { assetId: chosen.assetId, sha256: chosen.assetId, path: 'C:\\repo-worktrees\\feature\\src\\assets\\banner-b.png', relativePath: 'src/assets/banner-b.png' };
  const exportedSecond = { assetId: chosenSecond.assetId, sha256: chosenSecond.assetId, path: 'C:\\repo-worktrees\\feature\\src\\assets\\logo-c.png', relativePath: 'src/assets/logo-c.png' };
  const text = `Mude o cabeçalho.${selection.attachments.map((attachment, index) => visualAssetProjectInstruction({ attachmentId: attachment.id, assetId: attachment.assetId!, sha256: index ? exportedSecond.sha256 : exported.sha256, path: index ? exportedSecond.path : exported.path, relativePath: index ? exportedSecond.relativePath : exported.relativePath })).join('')}`;
  const projectAssetFiles = [
    { attachmentId: chosen.id, assetId: chosen.assetId!, sha256: exported.sha256, path: exported.path, relativePath: exported.relativePath },
    { attachmentId: chosenSecond.id, assetId: chosenSecond.assetId!, sha256: exportedSecond.sha256, path: exportedSecond.path, relativePath: exportedSecond.relativePath },
  ];
  await openCode.visualPreviewGenerate('C:/repo-worktrees/feature', 'visual-task', text, { providerID: 'provider', modelID: 'model' }, [reference, chosen, chosenSecond], 'ses', null, 'visual-submit-exact-path', 'C:/repo', projectAssetFiles);

  expect(invokeMock).toHaveBeenCalledWith('visual_preview_generate', expect.objectContaining({
    directory: 'C:/repo-worktrees/feature', assetDirectory: 'C:/repo',
    text: expect.stringContaining('"relativePath":"src/assets/banner-b.png"'),
    attachments: [reference, chosen, chosenSecond], projectAssetFiles,
  }));
  const submittedText = invokeMock.mock.calls[0]?.[1]?.text as string;
  expect(submittedText).toContain('"assetId":"' + 'b'.repeat(64) + '"');
  expect(submittedText).toContain('"assetId":"' + 'c'.repeat(64) + '"');
  expect(submittedText).not.toContain('C:\\\\repo-worktrees');
});

it('separa o diretório de execução da worktree selecionada da biblioteca estável do repositório', async () => {
  const reference = {
    id: 'worktree-ref', filename: 'objective.png', mime: 'image/png', size: 4,
    dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const,
    assetId: 'a'.repeat(64), assetProfileId: 'project' as const, assetProjectId: 'repo-id', assetScope: 'project:c:\\repo',
  };
  await openCode.send('C:/repo-worktrees/feature', 'ses_feature', 'Altere a página /conta.', { providerID: 'provider', modelID: 'vision' }, [reference], null, 'C:/repo');
  expect(invokeMock).toHaveBeenCalledWith('opencode_auto_send', expect.objectContaining({
    directory: 'C:/repo-worktrees/feature', assetDirectory: 'C:/repo', attachments: [reference],
  }));
  await openCode.visualPreviewGenerate('C:/repo-worktrees/feature', 'visual-feature', 'Altere a página /conta.', { providerID: 'provider', modelID: 'vision' }, [reference], 'ses_feature', null, 'visual-submit-feature', 'C:/repo');
  expect(invokeMock).toHaveBeenLastCalledWith('visual_preview_generate', expect.objectContaining({
    directory: 'C:/repo-worktrees/feature', assetDirectory: 'C:/repo', attachments: [reference],
  }));
});
