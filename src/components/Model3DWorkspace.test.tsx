// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
const listenerMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenerMock }));
vi.mock('./Model3DViewer', () => ({
  Model3DViewer: ({ model }: { model: { filename: string } }) => <div data-testid="model3d-preview">{model.filename}</div>,
}));
vi.mock('./Studio3DMaterialLibrary', () => ({
  Studio3DMaterialLibrary: () => <section aria-label="Biblioteca de materiais PBR (mock do teste)">Materiais PBR</section>,
}));
vi.mock('./Studio3DModelThumbnail', () => ({ Studio3DModelThumbnail: () => <span aria-hidden="true" /> }));

import { Model3DWorkspace } from './Model3DWorkspace';
import { createStudio3DItem, linkStudio3DModelFile, linkStudio3DReference, listStudio3DItems } from '../services/studio3d-library';
import { projectAssets } from '../services/project-assets';
import { paintPlanExperimentArtifactsAvailableLocally } from '../services/paint-plan-experiment';
import type { ProjectAsset, Studio3DMultiviewInputRequest } from '../types';

const projectId = 'f'.repeat(64);
const modelAssetId = 'b'.repeat(64);

function multiviewPreflight(request: Studio3DMultiviewInputRequest) {
  const referenceAssetIds = request.references.map(({ assetId }) => assetId);
  return {
    operationId: request.operationId,
    receivedReferenceAssetIds: referenceAssetIds,
    acceptedReferenceAssetIds: referenceAssetIds,
    engineInputReferenceAssetIds: [request.generationInputAssetId],
    capabilities: {
      backend: request.backend,
      mode: request.mode,
      inputMode: 'single_image',
      supportsMultipleImages: false,
      maximumInputImages: 1,
      supportsCameraMetadata: false,
      preservesExistingGeometry: false,
      separatesComponents: false,
      supportsPbrTextureOutput: request.backend === 'trellis_cpp' && request.mode === 'full',
      gpuBackend: request.backend === 'trellis_cpp' ? 'Vulkan' : 'DirectML',
      gpuTarget: request.backend === 'trellis_cpp' ? 'AMD Radeon RX 6750 XT' : 'Modelado runtime',
      evidence: 'code_contract',
      note: 'O contrato nativo atual encaminha uma imagem ao motor.',
    },
  };
}

function file(name: string, mime: string, bytes: Uint8Array): File {
  const result = new File([bytes], name, { type: mime });
  Object.defineProperty(result, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return result;
}

describe('fluxo base do Estúdio 3D', () => {
  let storedAssets: ProjectAsset[];
  let eventHandlers: Map<string, (event: { payload: unknown }) => void> = new Map();
  beforeEach(() => {
    localStorage.clear();
    projectAssets.invalidateListCache({ directory: '', personal: true });
    storedAssets = [];
    listenerMock.mockReset();
    listenerMock.mockImplementation(async (event: string, handler: (event: { payload: unknown }) => void) => {
      eventHandlers.set(event, handler);
      return vi.fn();
    });
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string; attachment?: { filename: string; mime: string; size: number }; request?: Studio3DMultiviewInputRequest }) => {
      if (command === 'opencode_personal_create_session') return { id: 'ses_paint_retry', title: '5B.2.1C' };
      if (command === 'opencode_personal_send') throw new Error("The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.");
      if (command === 'opencode_personal_session_is_active') return false;
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'studio3d_trellis_status') return {
        status: 'absent', message: 'Motor TRELLIS não configurado.', installationDirectory: 'C:/Local/Normandy/studio3d/engines/trellis',
        modelsDirectory: 'C:/Local/Normandy/studio3d/engines/trellis/versions/q4/models', version: null, backend: null,
        gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 13, configuration: null,
      };
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'studio3d_multiview_preflight' && args?.request) return multiviewPreflight(args.request);
      if (command === 'personal_asset_import' && args?.attachment) {
        const assetId = args.attachment.filename === 'reference.png' ? 'a'.repeat(64) : modelAssetId;
        const imported: ProjectAsset = {
          assetId, profileId: 'personal', projectId, filename: args.attachment.filename, mime: args.attachment.mime,
          size: args.attachment.size, sha256: assetId, addedAt: Date.now(), available: true, fileAvailable: true,
          referenceCount: 0, exports: [],
        };
        if (!storedAssets.some((asset) => asset.assetId === imported.assetId)) storedAssets.push(imported);
        return imported;
      }
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((item) => item.assetId === args?.assetId);
        return { asset, dataUrl: 'data:image/png;base64,AAAA' };
      }
      throw new Error(`unexpected command ${command}`);
    });
  });
  afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

  it('habilita a sessão dedicada sem exigir chat selecionado quando OpenCode, provedor e modelo de texto estão prontos', async () => {
    render(<Model3DWorkspace
      projectDirectory=""
      nativeAvailable
      personalMode
      connection="connected"
      connectedProviders={['opencode']}
      selectedModel={{ providerID: 'opencode', modelID: 'hy4-flash-free' }}
      selectedModelConfigured
      selectedModelSupportsTextInput
      selectedModelSupportsTextOutput
      selectedVariantConfigured
    />);

    const runButton = await screen.findByRole('button', { name: 'Criar sessão dedicada e interpretar' });
    expect((runButton as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/opencode\/hy4-flash-free/)).toBeTruthy();
  });

  it('explica falta de provedor/modelo e oferece Configurações sem acionar o experimento', async () => {
    const onConfigureProfile = vi.fn();
    render(<Model3DWorkspace projectDirectory="" nativeAvailable personalMode connection="connected" onConfigureProfile={onConfigureProfile} />);

    expect((await screen.findByRole('button', { name: 'Criar sessão dedicada e interpretar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Nenhum modelo está selecionado para este perfil/)).toBeTruthy();
    expect(screen.getByText(/Nenhum provedor aparece autenticado\/conectado neste perfil/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Configurar OpenCode \/ modelo' }));
    expect(onConfigureProfile).toHaveBeenCalledOnce();
    expect(invokeMock).not.toHaveBeenCalledWith('opencode_personal_create_session', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('opencode_personal_send', expect.anything());
  });

  it('distingue conexão do servidor de autenticação do provedor selecionado', async () => {
    render(<Model3DWorkspace
      projectDirectory=""
      nativeAvailable
      personalMode
      connection="connected"
      connectedProviders={[]}
      selectedModel={{ providerID: 'opencode', modelID: 'hy4-flash-free' }}
      selectedModelConfigured
      selectedModelSupportsTextInput
      selectedModelSupportsTextOutput
      selectedVariantConfigured
    />);

    expect((await screen.findByRole('button', { name: 'Criar sessão dedicada e interpretar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/não está autenticado\/conectado neste perfil/)).toBeTruthy();
  });

  it('mostra o erro real do modelo e libera uma nova tentativa explícita após confirmar sessão inativa', async () => {
    render(<Model3DWorkspace
      projectDirectory=""
      nativeAvailable
      personalMode
      connection="connected"
      connectedProviders={['openai']}
      selectedModel={{ providerID: 'openai', modelID: 'gpt-5.5', variant: 'codex' }}
      selectedModelConfigured
      selectedModelSupportsTextInput
      selectedModelSupportsTextOutput
      selectedVariantConfigured
    />);

    if (!paintPlanExperimentArtifactsAvailableLocally()) {
      const runButton = await screen.findByRole('button', { name: 'Criar sessão dedicada e interpretar' });
      fireEvent.click(runButton);

      expect(await screen.findByText(/artefatos originais do experimento 5B\.2\.1C estão ausentes ou inválidos/)).toBeTruthy();
      expect(invokeMock).not.toHaveBeenCalledWith('opencode_personal_create_session', expect.anything());
      expect(invokeMock).not.toHaveBeenCalledWith('opencode_personal_send', expect.anything());
      return;
    }

    const runButton = await screen.findByRole('button', { name: 'Criar sessão dedicada e interpretar' });
    fireEvent.click(runButton);

    expect(await screen.findByText(/The 'gpt-5\.5' model is not supported when using Codex with a ChatGPT account/)).toBeTruthy();
    await waitFor(() => expect((runButton as HTMLButtonElement).disabled).toBe(false));
    expect(invokeMock).toHaveBeenCalledWith('opencode_personal_create_session');
    expect(invokeMock).toHaveBeenCalledWith('opencode_personal_send', expect.objectContaining({
      sessionId: 'ses_paint_retry', providerId: 'openai', modelId: 'gpt-5.5', variant: 'codex', includeMirrorContext: false,
    }));
    expect(invokeMock).toHaveBeenCalledWith('opencode_personal_session_is_active', { sessionId: 'ses_paint_retry' });
    expect(invokeMock.mock.calls.filter(([command]) => command === 'opencode_personal_send')).toHaveLength(1);
  });

  it('cria um item genérico sem projeto e importa referências/modelos no armazenamento pessoal existente', async () => {
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do item 3D' }), { target: { value: 'Carro de teste' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo do modelo 3D' }), { target: { value: 'vehicle' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade futura do modelo 3D' }), { target: { value: 'animation' } });
    fireEvent.change(screen.getByLabelText('Selecionar imagens de referência 3D'), { target: { files: [file('reference.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))] } });
    fireEvent.change(screen.getByLabelText('Selecionar arquivos de modelo GLB ou GLTF'), { target: { files: [file('vehicle.glb', 'model/gltf-binary', new Uint8Array([1, 2, 3]))] } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar item 3D' }));

    expect((await screen.findAllByText('Carro de teste')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText(/Os bytes do modelo não correspondem ao Asset ID\/SHA-256 registrado/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(storedAssets).toHaveLength(2));
    expect(invokeMock.mock.calls.filter(([command]) => command === 'personal_asset_import')).toHaveLength(2);
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_export_to_worktree', expect.anything());

    const [item] = listStudio3DItems();
    expect(item).toMatchObject({
      name: 'Carro de teste', type: 'vehicle', purpose: 'animation', status: 'needs_review',
      referenceAssetIds: ['a'.repeat(64)], modelFiles: [{ assetId: modelAssetId, source: 'imported' }],
      projectAssociation: null,
    });
    expect(localStorage.getItem('normandy:studio-3d-library:v1')).not.toContain('data:image');
  });

  it('cria primeiro um registro aguardando referência sem criar projeto ou arquivo', async () => {
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do item 3D' }), { target: { value: 'Criatura de conceito' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo do modelo 3D' }), { target: { value: 'creature' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade futura do modelo 3D' }), { target: { value: 'concept' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar item 3D' }));

    expect((await screen.findAllByText('Criatura de conceito')).length).toBeGreaterThan(0);
    expect(listStudio3DItems()[0]).toMatchObject({ type: 'creature', purpose: 'concept', status: 'awaiting_reference', projectAssociation: null });
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_import', expect.anything());
  });

  it('inicia geração local pela imagem escolhida e associa somente o GLB confirmado como DirectML', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { itemId?: string; operationId?: string; referenceAssetId?: string; assetId?: string; attachment?: { filename: string; mime: string; size: number }; request?: Studio3DMultiviewInputRequest }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'não configurado', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
       if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'studio3d_multiview_preflight' && args?.request) return multiviewPreflight(args.request);
      if (command === 'personal_asset_import' && args?.attachment) {
        const imported: ProjectAsset = {
          assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: args.attachment.filename, mime: args.attachment.mime,
          size: args.attachment.size, sha256: 'a'.repeat(64), addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 0, exports: [],
        };
        storedAssets.push(imported);
        return imported;
      }
      if (command === 'studio3d_generation_start') return args?.operationId;
      if (command === 'personal_asset_read') return { asset: storedAssets.find((asset) => asset.assetId === args?.assetId), dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do item 3D' }), { target: { value: 'Cadeira TripoSR' } });
    fireEvent.change(screen.getByLabelText('Selecionar imagens de referência 3D'), { target: { files: [file('reference.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))] } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar item 3D' }));
    await screen.findAllByText('Cadeira TripoSR');
    expect(await screen.findByText(/Principal da geração · reference\.png/)).toBeTruthy();
    const generate = await screen.findByRole('button', { name: 'Gerar modelo 3D' });
    await waitFor(() => expect(generate.hasAttribute('disabled')).toBe(false));
    fireEvent.click(generate);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_generation_start', {
      operationId: expect.any(String), itemId: expect.any(String), referenceAssetId: 'a'.repeat(64),
      referenceSource: 'original', originalReferenceAssetId: 'a'.repeat(64),
    }));
    const startCall = invokeMock.mock.calls.find(([command]) => command === 'studio3d_generation_start');
    const operationId = startCall?.[1]?.operationId as string;
    eventHandlers.get('normandy:studio3d-generation-progress')?.({ payload: {
      operationId, stage: 'sampling', message: 'Calculando a geometria 3D · 50%', completed: 50, total: 100,
    } });
    expect(await screen.findByText(/Calculando a geometria 3D · 50%/)).toBeTruthy();
    const generatedAssetId = 'c'.repeat(64);
    eventHandlers.get('normandy:studio3d-generation-completed')?.({ payload: {
      operationId, referenceAssetId: 'a'.repeat(64), referenceSource: 'original', originalReferenceAssetId: 'a'.repeat(64),
      itemId: null, associationError: null,
      provider: 'DirectML · AMD Radeon RX 6750 XT', vertices: 42_394, triangles: 84_788,
      asset: { assetId: generatedAssetId, profileId: 'personal', projectId, filename: `studio3d-${operationId}.glb`, mime: 'model/gltf-binary', size: 1024,
        sha256: generatedAssetId, addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    } });
    await waitFor(() => expect(listStudio3DItems()[0]).toMatchObject({ status: 'generated', modelFiles: [{
      assetId: generatedAssetId, source: 'generated', primaryReferenceAssetId: 'a'.repeat(64),
      primaryReferenceSource: 'original', primaryReferenceOriginalAssetId: 'a'.repeat(64),
    }] }));
    expect(await screen.findByText(/Prontidão para rigging\/animação não foi validada/)).toBeTruthy();
  });

  it('envia --no-texture pelo modo somente geometria, mostra revisão pendente e não altera a biblioteca', async () => {
    const item = createStudio3DItem({ name: 'Cadeira geometria TRELLIS', type: 'object', purpose: 'static' });
    linkStudio3DReference(item.id, 'a'.repeat(64), 'front');
    const reference: ProjectAsset = {
      assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: 'triposr-chair.png', mime: 'image/png',
      size: 4, sha256: 'a'.repeat(64), addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 1, exports: [],
    };
    storedAssets.push(reference);
    invokeMock.mockImplementation(async (command: string, args?: { operationId?: string; assetId?: string; request?: Studio3DMultiviewInputRequest }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'studio3d_trellis_status') return {
        status: 'available', message: 'Arquivos Q4 validados.', installationDirectory: 'C:/Local/Normandy/trellis',
        modelsDirectory: 'C:/Local/Normandy/trellis/models', version: 'trellis.cpp v0.8.1', backend: 'Vulkan',
        gpuTarget: 'AMD Radeon RX 6750 XT', weightsRevision: 'a57397bd3d351599d9729fc144b3f87c3f87d65b',
        quantization: 'Q4', verifiedFiles: 13, totalFiles: 13,
        configuration: {
          resolution: 512, seed: 42, steps: 12, gpuIndex: 0, requireGpu: true, cpuFallbackAllowed: false,
          textureFormat: 'WebP', processEnvironment: { GGML_VK_DISABLE_INTEGER_DOT_PRODUCT: '1' },
        },
      };
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'studio3d_multiview_preflight' && args?.request) return multiviewPreflight(args.request);
      if (command === 'personal_asset_read') {
        return { asset: storedAssets.find((asset) => asset.assetId === args?.assetId), dataUrl: 'data:image/png;base64,AAAA' };
      }
      if (command === 'studio3d_trellis_generation_start') return args?.operationId;
      if (command === 'studio3d_trellis_generation_cancel') return true;
      throw new Error(`unexpected command ${command}`);
    });

    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    expect((await screen.findAllByText('Cadeira geometria TRELLIS')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar referências / novo modelo' }));
    fireEvent.click(await screen.findByRole('radio', { name: /TRELLIS\.2 · disponível/ }));
    const completeMode = screen.getByRole('radio', { name: /Completo · geometria e texturização/ });
    expect((completeMode as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Somente geometria · sem UVs\/texturas/ }));
    const libraryBefore = localStorage.getItem('normandy:studio-3d-library:v1');

    fireEvent.click(await screen.findByRole('button', { name: 'Gerar modelo 3D' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_trellis_generation_start', {
      operationId: expect.any(String), referenceAssetId: 'a'.repeat(64), timeoutSeconds: null, generationMode: 'geometry_only',
    }));
    const operationId = invokeMock.mock.calls.find(([command]) => command === 'studio3d_trellis_generation_start')?.[1]?.operationId as string;
    eventHandlers.get('normandy:studio3d-trellis-generation-progress')?.({ payload: {
      operationId, generationMode: 'geometry_only', stage: 'sparse_structure', message: 'Geometria TRELLIS · 3/12',
      completed: 3, total: 12, logsDirectory: 'C:/Local/Normandy/staging/op-geometry',
    } });
    expect(await screen.findByText('Modo: Somente geometria · logs: C:/Local/Normandy/staging/op-geometry · a interface permanece disponível')).toBeTruthy();
    eventHandlers.get('normandy:studio3d-trellis-generation-completed')?.({ payload: {
      operationId, referenceAssetId: 'a'.repeat(64), outputPath: 'C:/Local/Normandy/staging/op-geometry/generated.glb',
      logsDirectory: 'C:/Local/Normandy/staging/op-geometry', runtimeVersion: 'trellis.cpp v0.8.1', backend: 'Vulkan',
      gpu: 'AMD Radeon RX 6750 XT', sha256: 'd'.repeat(64), vertices: 3, triangles: 1, elapsedSeconds: 4,
      generationMode: 'geometry_only', resultLabel: 'Geometria gerada — aguardando revisão',
      provenance: { engine: 'trellis.cpp', resultOrigin: 'local_staging' },
    } });

    expect(await screen.findByText(/Geometria gerada — aguardando revisão/)).toBeTruthy();
    expect(localStorage.getItem('normandy:studio-3d-library:v1')).not.toBe(libraryBefore);
    expect(listStudio3DItems()[0]?.modelFiles).toHaveLength(0);
    expect(listStudio3DItems()[0]?.multiviewTraces?.[0]).toMatchObject({ state: 'completed', backend: 'trellis_cpp', mode: 'geometry_only' });
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_import', expect.anything());
  });

  it('adiciona e organiza várias imagens no mesmo item com papéis de vista', async () => {
    const item = createStudio3DItem({ name: 'Carro com vistas', type: 'vehicle', purpose: 'concept' });
    invokeMock.mockImplementation(async (command: string, args?: { attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'personal_asset_import' && args?.attachment) {
        const assetId = args.attachment.filename === 'front.png' ? 'a'.repeat(64) : 'd'.repeat(64);
        const imported: ProjectAsset = {
          assetId, profileId: 'personal', projectId, filename: args.attachment.filename, mime: args.attachment.mime,
          size: args.attachment.size, sha256: assetId, addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 0, exports: [],
        };
        storedAssets.push(imported);
        return imported;
      }
      if (command === 'personal_asset_read') return { asset: storedAssets[0], dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    expect((await screen.findAllByText('Carro com vistas')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar referências / novo modelo' }));
    fireEvent.change(await screen.findByLabelText('Selecionar vistas complementares'), { target: { files: [
      file('front.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
      file('side.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01])),
    ] } });
    fireEvent.change(screen.getByLabelText('Vista padrão deste lote'), { target: { value: 'right_side' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar 2 vista(s)' }));
    await waitFor(() => expect(listStudio3DItems()[0]).toMatchObject({
      referenceAssetIds: ['a'.repeat(64), 'd'.repeat(64)],
      referenceViews: { ['a'.repeat(64)]: 'right_side', ['d'.repeat(64)]: 'right_side' },
      primaryReferenceAssetId: 'a'.repeat(64),
    }));
    expect(listStudio3DItems()[0]?.id).toBe(item.id);
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_export_to_worktree', expect.anything());
    expect(await screen.findByText(/motores atuais declaram entrada de uma imagem/i)).toBeTruthy();
  });

  it('identifica conteúdo duplicado no lote e informa explicitamente a referência não anexada', async () => {
    const item = createStudio3DItem({ name: 'Referências duplicadas', type: 'vehicle', purpose: 'concept' });
    invokeMock.mockImplementation(async (command: string, args?: { attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'personal_asset_import' && args?.attachment) {
        const imported: ProjectAsset = {
          assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: args.attachment.filename,
          mime: args.attachment.mime, size: args.attachment.size, sha256: 'a'.repeat(64), addedAt: 1,
          available: true, fileAvailable: true, referenceCount: 0, exports: [],
        };
        storedAssets.push(imported);
        return imported;
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    await screen.findAllByText('Referências duplicadas');
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar referências / novo modelo' }));
    fireEvent.change(await screen.findByLabelText('Selecionar vistas complementares'), { target: { files: [
      file('front.png', 'image/png', new Uint8Array([1, 2, 3])),
      file('front-copy.png', 'image/png', new Uint8Array([1, 2, 3])),
    ] } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar 2 vista(s)' }));

    expect(await screen.findByText(/Duplicadas ignoradas explicitamente: front-copy\.png/)).toBeTruthy();
    expect(invokeMock.mock.calls.filter(([command]) => command === 'personal_asset_import')).toHaveLength(1);
    expect(listStudio3DItems()[0]?.referenceAssetIds).toHaveLength(1);
    expect(listStudio3DItems()[0]?.id).toBe(item.id);
  });

  it('persiste finalidade e prioridade por imagem e encaminha ao preflight apenas as referências selecionadas', async () => {
    const item = createStudio3DItem({ name: 'Riffshot multivista', type: 'vehicle', purpose: 'animation' });
    const frontId = 'a'.repeat(64);
    const rearId = 'd'.repeat(64);
    const unusedId = 'e'.repeat(64);
    linkStudio3DReference(item.id, frontId, 'front');
    linkStudio3DReference(item.id, rearId, 'rear');
    linkStudio3DReference(item.id, unusedId, 'right_side');
    storedAssets.push(...[
      { assetId: frontId, filename: 'front.png' }, { assetId: rearId, filename: 'rear.png' }, { assetId: unusedId, filename: 'right.png' },
    ].map(({ assetId, filename }) => ({
      assetId, profileId: 'personal' as const, projectId, filename, mime: 'image/png', size: 4,
      sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
    })));

    render(<Model3DWorkspace projectDirectory="C:/RiffshotRacing" nativeAvailable />);
    await screen.findAllByText('Riffshot multivista');
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar referências / novo modelo' }));
    fireEvent.change(screen.getByLabelText('Finalidade de rear.png'), { target: { value: 'appearance' } });
    fireEvent.change(screen.getByLabelText('Prioridade de rear.png'), { target: { value: '93' } });
    fireEvent.click(screen.getByLabelText('Incluir right.png na operação'));
    await waitFor(() => expect(listStudio3DItems()[0]?.referenceMetadata?.[rearId]).toMatchObject({ purpose: 'appearance', priority: 93 }));

    fireEvent.click(await screen.findByRole('button', { name: 'Enviar conjunto ao preflight / consultar capacidade' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_multiview_preflight', expect.objectContaining({ request: expect.objectContaining({
      studio3DItemId: item.id,
      backend: 'modelado_triposr',
      references: expect.arrayContaining([
        expect.objectContaining({ assetId: frontId }),
        expect.objectContaining({ assetId: rearId, purpose: 'appearance', priority: 93 }),
      ]),
    }) })));
    const preflightCall = invokeMock.mock.calls.find(([command]) => command === 'studio3d_multiview_preflight');
    const request = preflightCall?.[1]?.request as Studio3DMultiviewInputRequest;
    expect(request.references.map(({ assetId }) => assetId)).toEqual([frontId, rearId]);
    await waitFor(() => expect(listStudio3DItems()[0]?.multiviewTraces?.[0]).toMatchObject({
      state: 'prepared', capabilities: { inputMode: 'single_image', supportsMultipleImages: false },
      expectedEngineInputReferenceAssetIds: [frontId],
      references: [
        { assetId: frontId, forwardedToOrchestrator: true, receivedByNativeBackend: true, passedToGenerationEngine: false },
        { assetId: rearId, forwardedToOrchestrator: true, receivedByNativeBackend: true, passedToGenerationEngine: false },
        { assetId: unusedId, selectedForProcessing: false, forwardedToOrchestrator: false, receivedByNativeBackend: false },
      ],
    }));
  });

  it('permite mudar e deixa evidente a referência principal escolhida no item', async () => {
    const item = createStudio3DItem({ name: 'Referência principal', type: 'vehicle', purpose: 'static' });
    linkStudio3DReference(item.id, 'a'.repeat(64), 'front');
    linkStudio3DReference(item.id, 'd'.repeat(64), 'side');
    storedAssets.push(
      { assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: 'front.png', mime: 'image/png', size: 4, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: 'd'.repeat(64), profileId: 'personal', projectId, filename: 'side.png', mime: 'image/png', size: 4, sha256: 'd'.repeat(64), addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    const primary = await screen.findByLabelText('Imagem de referência principal');
    fireEvent.change(primary, { target: { value: 'd'.repeat(64) } });

    await waitFor(() => expect(listStudio3DItems().find((candidate) => candidate.id === item.id)?.primaryReferenceAssetId).toBe('d'.repeat(64)));
    expect(await screen.findByText(/Principal da geração ·/)).toBeTruthy();
    expect((screen.getByLabelText('Imagem de referência principal') as HTMLSelectElement).value).toBe('d'.repeat(64));
  });

  it('cancela sem rebaixar a qualidade nem remover a versão GLB já salva', async () => {
    const item = createStudio3DItem({ name: 'Modelo já salvo', type: 'vehicle', purpose: 'static' });
    linkStudio3DReference(item.id, 'a'.repeat(64));
    linkStudio3DModelFile(item.id, modelAssetId, 'generated');
    storedAssets.push(
      { assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: 'reference.png', mime: 'image/png', size: 4, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: modelAssetId, profileId: 'personal', projectId, filename: 'saved.glb', mime: 'model/gltf-binary', size: 12, sha256: modelAssetId, addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    invokeMock.mockImplementation(async (command: string, args?: { operationId?: string; assetId?: string; request?: Studio3DMultiviewInputRequest }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'não configurado', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'studio3d_multiview_preflight' && args?.request) return multiviewPreflight(args.request);
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      if (command === 'studio3d_generation_start') return args?.operationId;
      if (command === 'studio3d_generation_cancel') return true;
      if (command === 'studio3d_generation_status') return null;
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    await screen.findAllByText('Modelo já salvo');
    fireEvent.click(screen.getByRole('button', { name: 'Gerar modelo 3D' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_generation_start', expect.objectContaining({ referenceAssetId: 'a'.repeat(64) })));
    const operationId = invokeMock.mock.calls.find(([command]) => command === 'studio3d_generation_start')?.[1]?.operationId as string;
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar geração' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_generation_cancel', { operationId }));
    eventHandlers.get('normandy:studio3d-generation-failed')?.({ payload: { operationId, error: 'Cancelada pelo usuário', cancelled: true } });
    expect(await screen.findByText('Geração cancelada. Nenhum GLB parcial foi registrado.')).toBeTruthy();
    expect(listStudio3DItems()[0]).toMatchObject({ status: 'generated', modelFiles: [{ assetId: modelAssetId, source: 'generated' }] });
    expect(storedAssets.some((asset) => asset.assetId === modelAssetId && asset.fileAvailable)).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_remove', expect.anything());
  });

  it('reabre o visualizador ao alternar itens diferentes que compartilham o mesmo Asset GLB', async () => {
    const first = createStudio3DItem({ name: 'Cadeira importada', type: 'object', purpose: 'static' });
    const second = createStudio3DItem({ name: 'Cadeira gerada', type: 'object', purpose: 'static' });
    linkStudio3DModelFile(first.id, modelAssetId, 'imported');
    linkStudio3DModelFile(second.id, modelAssetId, 'generated');
    storedAssets.push({
      assetId: modelAssetId, profileId: 'personal', projectId, filename: 'shared-chair.glb', mime: 'model/gltf-binary',
      size: 64, sha256: modelAssetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
    });
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((item) => item.assetId === args?.assetId);
        return { asset, dataUrl: 'data:model/gltf-binary;base64,AAAA' };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    expect((await screen.findByTestId('model3d-preview')).textContent).toBe('shared-chair.glb');
    window.dispatchEvent(new CustomEvent('normandy:studio-3d-item-select', { detail: second.id }));
    await waitFor(() => expect(listStudio3DItems().find((item) => item.id === second.id)).toBeDefined());
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === 'personal_asset_read')).toHaveLength(2));
    expect(screen.getByTestId('model3d-preview').textContent).toBe('shared-chair.glb');
    expect(screen.getAllByText(/Cadeira gerada/).length).toBeGreaterThan(0);
  });

  it('mantém o editor de componentes fora do grid do visualizador', async () => {
    const item = createStudio3DItem({ name: 'Veículo com peças independentes', type: 'vehicle', purpose: 'static' });
    linkStudio3DModelFile(item.id, modelAssetId, 'imported');
    storedAssets.push({
      assetId: modelAssetId, profileId: 'personal', projectId, filename: 'five-part-car.glb', mime: 'model/gltf-binary',
      size: 64, sha256: modelAssetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
    });
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'studio3d_trellis_refinement_sources' || command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'não configurado', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      throw new Error(`unexpected command ${command}`);
    });

    const { container } = render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    const viewport = await screen.findByRole('region', { name: 'Visualizador 3D do item selecionado' });
    const editor = await screen.findByRole('region', { name: 'Estrutura editável de componentes GLB' });
    const mechanicalPreparation = await screen.findByRole('region', { name: 'Preparação mecânica do veículo' });
    const preview = viewport.closest('.model3d-workspace__preview');
    const geometryPanel = editor.closest('.model3d-workspace__tools-panel--geometry');

    expect(preview).not.toBeNull();
    expect(geometryPanel).not.toBeNull();
    expect(preview?.contains(editor)).toBe(false);
    expect(preview?.contains(mechanicalPreparation)).toBe(false);
    expect(container.querySelector('.model3d-workspace__body')?.contains(preview)).toBe(true);
    expect(container.querySelector('.model3d-workspace__body')?.contains(geometryPanel)).toBe(true);
    expect(geometryPanel?.contains(mechanicalPreparation)).toBe(true);
  });

  it('filtra Meus modelos e sincroniza a versão escolhida com visualizador e seleção ativa', async () => {
    const item = createStudio3DItem({ name: 'Busca cadeira', type: 'object', purpose: 'static' });
    const firstId = 'b'.repeat(64);
    const secondId = 'c'.repeat(64);
    linkStudio3DModelFile(item.id, firstId, 'generated');
    linkStudio3DModelFile(item.id, secondId, 'imported');
    storedAssets.push(
      { assetId: firstId, profileId: 'personal', projectId, filename: 'cadeira-v1.glb', mime: 'model/gltf-binary', size: 12, sha256: firstId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: secondId, profileId: 'personal', projectId, filename: 'cadeira-v2.glb', mime: 'model/gltf-binary', size: 16, sha256: secondId, addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'studio3d_trellis_refinement_sources' || command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'não configurado', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    const search = await screen.findByRole('searchbox', { name: 'Buscar modelo' });
    fireEvent.change(search, { target: { value: 'não existe' } });
    expect(screen.queryByRole('button', { name: /Busca cadeira/ })).toBeNull();
    fireEvent.change(search, { target: { value: 'Busca cadeira' } });
    const modelCard = await screen.findByRole('button', { name: /Busca cadeira/ });
    expect(modelCard.getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByRole('combobox', { name: 'Versão do modelo Busca cadeira' }), { target: { value: secondId } });
    await waitFor(() => expect(screen.getByTestId('model3d-preview').textContent).toContain('cadeira-v2.glb'));
    fireEvent.click(screen.getByRole('tab', { name: 'Histórico' }));
    expect(screen.getByRole('button', { name: /Versão 2 · cadeira-v2\.glb/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('compara lado a lado duas versões GLB lidas e verificadas da biblioteca pessoal', async () => {
    const item = createStudio3DItem({ name: 'Carro para comparar', type: 'vehicle', purpose: 'static' });
    linkStudio3DModelFile(item.id, 'b'.repeat(64), 'generated');
    linkStudio3DModelFile(item.id, 'c'.repeat(64), 'generated');
    storedAssets.push(
      { assetId: 'b'.repeat(64), profileId: 'personal', projectId, filename: 'carro-v1.glb', mime: 'model/gltf-binary', size: 16, sha256: 'b'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: 'c'.repeat(64), profileId: 'personal', projectId, filename: 'carro-v2.glb', mime: 'model/gltf-binary', size: 20, sha256: 'c'.repeat(64), addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      throw new Error(`unexpected command ${command}`);
    });

    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    await screen.findByText('carro-v1.glb');
    fireEvent.click(screen.getByRole('tab', { name: 'Histórico' }));
    fireEvent.click(screen.getByRole('button', { name: 'Comparar versões' }));
    const comparison = await screen.findByRole('region', { name: 'Comparação visual entre versões registradas' });
    await waitFor(() => expect(within(comparison).getAllByTestId('model3d-preview')).toHaveLength(2));
    expect(within(comparison).getByText('SELECIONADA · carro-v1.glb')).toBeTruthy();
    expect(within(comparison).getByText('COMPARAÇÃO · carro-v2.glb')).toBeTruthy();
  });

  it('registra aprovação visual e só importa a cópia imutável após confirmação explícita', async () => {
    const item = createStudio3DItem({ name: 'Axel Ryder em revisão', type: 'vehicle', purpose: 'static' });
    linkStudio3DReference(item.id, 'b'.repeat(64), 'front');
    const previousVersionAssetId = 'd'.repeat(64);
    linkStudio3DModelFile(item.id, previousVersionAssetId, 'generated');
    storedAssets.push({
      assetId: previousVersionAssetId, profileId: 'personal', projectId, filename: 'axel-ryder-version-2.glb',
      mime: 'model/gltf-binary', size: 32, sha256: previousVersionAssetId, addedAt: 1,
      available: true, fileAvailable: true, referenceCount: 0, exports: [],
    });
    const approvedVersion3AssetId = 'e'.repeat(64);
    linkStudio3DModelFile(item.id, approvedVersion3AssetId, 'imported');
    storedAssets.push({
      assetId: approvedVersion3AssetId, profileId: 'personal', projectId, filename: 'axel-ryder-version-3-approved.glb',
      mime: 'model/gltf-binary', size: 32, sha256: approvedVersion3AssetId, addedAt: 1,
      available: true, fileAvailable: true, referenceCount: 0, exports: [],
    });
    const operationId = '3610f31c-e589-4f72-a6eb-676c3756bea7';
    const sourceOperationId = 'c43c7b8c-9251-42f4-b234-d45a28c25c99';
    const sourceGlbSha256 = 'a'.repeat(64);
    const approvedBytes = new TextEncoder().encode('approved-geometry-fixture');
    const approvedSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', approvedBytes)))
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const dataUrl = `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...approvedBytes))}`;
    const metrics = {
      sourceVertices: 100, sourceTriangles: 200, vertices: 80, triangles: 120, bytes: approvedBytes.length,
      sha256: approvedSha256, connectedParts: 3, boundaryEdges: 2, nonManifoldEdges: 1, degenerateTriangles: 0,
      topologyAnalysis: 'complete',
      silhouetteIou: Object.fromEntries(['front', 'side', 'top', 'perspective'].map((view) => [view, {
        referencePixels: 100, candidatePixels: 101, intersectionOverUnion: 0.98,
        referenceBounds: [1, 2, 20, 30], candidateBounds: [1, 2, 20, 30],
      }])),
      blenderExportTriangleDifference: 1, withinViewerFileLimit: true, withinViewerTopologyLimit: true,
    };
    let reviewState = {
      history: [] as { decision: string; reviewedAt: number; notes: string; geometrySha256: string }[],
      approvedSnapshotSha256: null as string | null, registeredAssetId: null as string | null, registeredItemId: null as string | null, registeredAt: null as number | null,
    };
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'sem runtime', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'studio3d_trellis_refinement_sources') return [];
      if (command === 'studio3d_trellis_refinement_reviews') return [{
        operationId, sourceOperationId, referenceAssetId: 'b'.repeat(64), referenceFilename: 'axel.png', sourceGlbSha256,
        resultLabel: 'Geometria refinada — aguardando revisão', metrics, warnings: ['2 arestas abertas; topologia requer revisão.'], review: reviewState,
      }];
      if (command === 'studio3d_trellis_refinement_read_result') return {
        operationId, sourceOperationId, filename: 'generated-refined-geometry-only.glb', mime: 'model/gltf-binary',
        size: approvedBytes.length, sha256: approvedSha256, dataUrl,
        resultLabel: 'Geometria refinada — aguardando revisão', metrics, provenance: { cpuOnly: true },
        warnings: ['2 arestas abertas; topologia requer revisão.'],
      };
      if (command === 'studio3d_trellis_refinement_read_source') return {
        operationId, sourceOperationId, filename: 'generated-original-copy.glb', mime: 'model/gltf-binary',
        size: 24, sha256: sourceGlbSha256, dataUrl: `data:model/gltf-binary;base64,${btoa('original-fixture')}`,
      };
      if (command === 'studio3d_trellis_refinement_review') {
        const decision = args?.decision as string;
        reviewState = {
          history: [...reviewState.history, { decision, reviewedAt: Date.now(), notes: String(args?.notes ?? ''), geometrySha256: approvedSha256 }],
          approvedSnapshotSha256: decision === 'approved_visual_for_texturing' ? approvedSha256 : reviewState.approvedSnapshotSha256,
          registeredAssetId: reviewState.registeredAssetId, registeredItemId: reviewState.registeredItemId, registeredAt: reviewState.registeredAt,
        };
        return reviewState;
      }
      if (command === 'studio3d_trellis_refinement_read_approved') return {
        operationId, sourceOperationId, filename: 'generated-refined-geometry-only.approved.glb', mime: 'model/gltf-binary',
        size: approvedBytes.length, sha256: approvedSha256, dataUrl, approvedAt: reviewState.history.at(-1)?.reviewedAt,
      };
      if (command === 'studio3d_trellis_refinement_mark_registered') {
        reviewState = { ...reviewState, registeredAssetId: String(args?.assetId), registeredItemId: String(args?.itemId), registeredAt: Date.now() };
        return reviewState;
      }
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'personal_asset_import' && args?.attachment) {
        const attachment = args.attachment as { filename: string; mime: string; size: number };
        const imported: ProjectAsset = {
          assetId: approvedSha256, profileId: 'personal', projectId, filename: attachment.filename, mime: attachment.mime,
          size: attachment.size, sha256: approvedSha256, addedAt: Date.now(), available: true, fileAvailable: true,
          referenceCount: 0, exports: [],
        };
        storedAssets.push(imported);
        return imported;
      }
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      throw new Error(`unexpected command ${command}`);
    });

    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    expect((await screen.findByTestId('model3d-preview')).textContent).toContain('axel-ryder-version-2.glb');
    expect(screen.getAllByText(/Axel Ryder em revisão/).length).toBeGreaterThan(0);
    expect(within(screen.getByRole('region', { name: 'Prévia e arquivos do item 3D' })).getByText(/Versão 1 · axel-ryder-version-2\.glb/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Histórico' }));
    fireEvent.click(await screen.findByRole('button', { name: /Versão 2 · axel-ryder-version-3-approved\.glb/ }));
    await waitFor(() => expect(screen.getByTestId('model3d-preview').textContent).toContain('axel-ryder-version-3-approved.glb'));
    expect(within(screen.getByRole('region', { name: 'Prévia e arquivos do item 3D' })).getByText(/Versão 2 · axel-ryder-version-3-approved\.glb/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Materiais' }));
    expect(await screen.findByLabelText('Biblioteca de materiais PBR (mock do teste)')).toBeTruthy();
    expect((screen.getByTestId('model3d-preview').textContent ?? '')).toContain('axel-ryder-version-3-approved.glb');
    fireEvent.click(await screen.findByRole('tab', { name: 'Refinamento' }));
    expect(await screen.findByLabelText('Resultado refinado para revisão')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('model3d-preview')).toHaveLength(3));
    expect(screen.getAllByText('2 arestas abertas; topologia requer revisão.')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Observações da revisão geométrica'), { target: { value: 'Corrigir a proporção da lateral.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar ajustes' }));
    await waitFor(() => expect(reviewState.history[0]?.decision).toBe('adjustments_requested'));
    fireEvent.click(screen.getByRole('button', { name: 'Reprovar' }));
    await waitFor(() => expect(reviewState.history[1]?.decision).toBe('rejected'));
    fireEvent.change(screen.getByLabelText('Observações da revisão geométrica'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar visualmente' }));
    await waitFor(() => expect(screen.getAllByText(/snapshot imutável/).length).toBeGreaterThan(0));
    expect(reviewState.history.map((entry) => entry.decision)).toEqual(['adjustments_requested', 'rejected', 'approved_visual_for_texturing']);
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_import', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: 'Preparar cadastro definitivo na biblioteca…' }));
    expect(await screen.findByRole('region', { name: 'Confirmação explícita do cadastro na biblioteca' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar cadastro' }));
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_import', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: 'Preparar cadastro definitivo na biblioteca…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar cadastro definitivo' }));
    await waitFor(() => expect(listStudio3DItems()[0]?.modelFiles.some((version) => version.assetId === approvedSha256
      && version.source === 'refined' && version.geometryRefinement?.operationId === operationId
      && version.geometryRefinement.refinedSha256 === approvedSha256)).toBe(true));
    expect(invokeMock).toHaveBeenCalledWith('studio3d_trellis_refinement_mark_registered', {
      operationId, assetId: approvedSha256, itemId: item.id,
    });
    expect(screen.getAllByText(/não está pronta para rigging, animação ou jogo/).length).toBeGreaterThan(0);
  });

  it('encaminha PNGs multivista ao Visual Hull, reserva uma perspectiva e vincula o GLB experimental ao item', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'].map((letter) => letter.repeat(64));
    const item = createStudio3DItem({ name: 'Objeto multivista de teste', type: 'object', purpose: 'static' });
    const perspectives = ['front', 'left_side', 'rear', 'top', 'right_side'] as const;
    for (const [index, assetId] of ids.entries()) {
      linkStudio3DReference(item.id, assetId, perspectives[index]);
      storedAssets.push({
        assetId, profileId: 'personal', projectId, filename: `${perspectives[index]}.png`, mime: 'image/png',
        size: 1024, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
      });
    }
    const resultId = 'f'.repeat(64);
    const maskReports = [...ids].map((assetId) => ({
      assetId, width: 480, height: 360, source: 'png_alpha_mask', foregroundFraction: 0.6,
      connectedForegroundComponents: 1, discardedForegroundFraction: 0, touchesImageEdge: false, thresholdRgbDelta: null, warning: null,
    }));
    const cameraReports = [...ids].map((assetId, index) => ({
      assetId, projection: 'orthographic', calibration: index === 4 ? 'estimated_canonical' : 'user_supplied',
      position: [0, 0, 4], orientationQuaternion: [0, 0, 0, 1], principalPoint: [0.5, 0.5], scaleOrFocalLength: 3, confidence: 0.8,
    }));
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'sem runtime', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'studio3d_trellis_refinement_sources' || command === 'studio3d_trellis_refinement_reviews') return [];
      if (command === 'personal_assets_list') return [...storedAssets];
      if (command === 'studio3d_visual_hull_generate') {
        const request = args?.request as { operationId: string; references: { assetId: string }[]; evaluationAssetId: string };
        const asset: ProjectAsset = { assetId: resultId, profileId: 'personal', projectId, filename: `visual-hull-${request.operationId}.glb`, mime: 'model/gltf-binary', size: 4096, sha256: resultId, addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
        storedAssets.push(asset);
        const silhouetteComparisons = [{ assetId: request.evaluationAssetId, independentHoldout: true }, ...request.references.map((reference) => ({ assetId: reference.assetId, independentHoldout: false }))]
          .map((comparison) => ({ ...comparison, silhouetteIou: comparison.independentHoldout ? 0.77 : 0.82, referencePngDataUrl: 'data:image/png;base64,AAAA', reconstructionPngDataUrl: 'data:image/png;base64,AAAA' }));
        return { operationId: request.operationId, asset, report: {
          schema: 'normandy.studio3d.visual-hull-report.v1', backend: 'visual_hull_cpu_experimental',
          trainingAssetIds: request.references.map((reference) => reference.assetId), heldOutAssetId: request.evaluationAssetId,
          heldOutSilhouetteIou: 0.77, evaluationRasterSize: [43, 16], worldExtentsXyz: [3, 1.5, 1.1],
          dimensionCalibrationSource: 'estimated_from_training_silhouette_aspect_ratios', dimensionViewsUsed: 3,
          trainingSilhouetteIouByAsset: request.references.map((reference) => [reference.assetId, 0.82]),
          occupiedVoxels: 1000, resolutionXyz: [32, 16, 12], connectedComponents: 1, vertices: 2000, triangles: 4000,
          boundaryEdges: 0, nonManifoldEdges: 0, elapsedMs: 400, estimatedCameras: 5,
          maskReports, cameraReports, baselinePhase2A: { trainingIouByView: {}, warning: 'IoU anterior não é independente.' }, limitations: ['Envelope, não topologia final.'],
        }, silhouetteComparisons };
      }
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      throw new Error(`unexpected command ${command}`);
    });

    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconstruir + avaliar vista reservada' }));
    await waitFor(() => expect(listStudio3DItems().find((candidate) => candidate.id === item.id)?.modelFiles.some((model) => model.assetId === resultId)).toBe(true));
    const call = invokeMock.mock.calls.find(([command]) => command === 'studio3d_visual_hull_generate');
    const request = call?.[1]?.request as { operationId: string; references: { assetId: string }[]; evaluationAssetId: string };
    expect(request.references.map((reference) => reference.assetId)).toEqual(ids.slice(0, 4));
    expect(request.evaluationAssetId).toBe(ids[4]);
    expect(request.references).not.toEqual(expect.arrayContaining([expect.objectContaining({ assetId: ids[4] })]));
    expect(await screen.findByText(/holdout IoU 0\.770/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Visual Hull CPU experimental' })).toBeTruthy();
    expect(screen.getAllByRole('img', { name: /Silhueta projetada da malha/ })).toHaveLength(5);
  });
});
