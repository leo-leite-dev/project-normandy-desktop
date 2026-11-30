import { useEffect, useRef, useState } from 'react';
import { AmbientLight, Color, DirectionalLight, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, SphereGeometry, WebGLRenderer } from 'three';
import type { Studio3DMaterial } from '../services/studio3d-materials';
import { createStudio3DMaterialId, initializeStudio3DMaterialPresets, saveStudio3DMaterial } from '../services/studio3d-materials';
import type { Model3DRegionSelectionState } from './Model3DViewer';

function MaterialSphere({ material }: { material: Studio3DMaterial }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true }); }
    catch { setError(true); return; }
    setError(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const width = Math.max(canvas.clientWidth, 1);
    const height = Math.max(canvas.clientHeight, 1);
    renderer.setSize(width, height, false);
    const scene = new Scene();
    const camera = new PerspectiveCamera(35, width / height, 0.1, 20);
    camera.position.set(0, 0, 3.4);
    scene.add(new AmbientLight(0xffffff, 1.1));
    const key = new DirectionalLight(0xffffff, 3.2);
    key.position.set(-2, 3, 4);
    scene.add(key);
    const rim = new DirectionalLight(0x57c9ee, 1.6);
    rim.position.set(3, 0, -2);
    scene.add(rim);
    const sphere = new Mesh(new SphereGeometry(0.85, 48, 32), new MeshStandardMaterial({
      color: new Color(material.baseColor), metalness: material.metallic, roughness: material.roughness,
      emissive: new Color(material.emissive), emissiveIntensity: material.emissive === '#000000' ? 0 : 1,
    }));
    scene.add(sphere);
    renderer.render(scene, camera);
    return () => {
      sphere.geometry.dispose();
      (sphere.material as MeshStandardMaterial).dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      scene.clear();
    };
  }, [material]);
  return <div className="studio3d-material__sphere" aria-label={`Prévia 3D de ${material.name}`}>
    <canvas ref={canvasRef} aria-hidden="true" />
    {error && <small role="status">Prévia WebGL indisponível</small>}
  </div>;
}

export function Studio3DMaterialLibrary({ onApply, regionSelection, onApplyToSelection, onUndoRegionMaterial, onRestoreRegionMaterials }: {
  onApply: (material: Studio3DMaterial | null) => void;
  regionSelection?: Model3DRegionSelectionState;
  onApplyToSelection?: (material: Studio3DMaterial) => number;
  onUndoRegionMaterial?: () => boolean;
  onRestoreRegionMaterials?: () => number;
}) {
  const [materials, setMaterials] = useState<Studio3DMaterial[]>([]);
  const [draft, setDraft] = useState<Studio3DMaterial | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const selectingRegion = regionSelection?.selectionMode === 'select';
  useEffect(() => {
    try {
      const initial = initializeStudio3DMaterialPresets();
      setMaterials(initial);
      setDraft(initial[0] ?? null);
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)); }
  }, []);

  function update<K extends keyof Studio3DMaterial>(key: K, value: Studio3DMaterial[K]) {
    if (!draft) return;
    const next = { ...draft, [key]: value };
    setDraft(next);
    if (!selectingRegion) onApply(next);
    setMessage(null);
  }

  function newMaterial() {
    const material: Studio3DMaterial = { id: createStudio3DMaterialId(), name: 'Novo material', baseColor: '#159dcc', metallic: 0.5, roughness: 0.5, emissive: '#000000', updatedAt: Date.now() };
    setDraft(material);
    if (!selectingRegion) onApply(material);
  }

  function saveDraft() {
    if (!draft) return;
    try {
      const saved = saveStudio3DMaterial({ id: draft.id.startsWith('preset-') ? createStudio3DMaterialId() : draft.id,
        name: draft.name, baseColor: draft.baseColor, metallic: draft.metallic, roughness: draft.roughness, emissive: draft.emissive });
      setMaterials((current) => [...current.filter((item) => item.id !== saved.id), saved]);
      setDraft(saved);
      if (!selectingRegion) onApply(saved);
      setMessage('Material salvo nesta biblioteca local.');
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)); }
  }

  function applyToSelectedFaces() {
    if (!draft) return;
    const applied = onApplyToSelection?.(draft) ?? 0;
    setMessage(applied > 0
      ? `“${draft.name}” aplicado temporariamente a ${applied.toLocaleString('pt-BR')} faces selecionadas. O GLB e os Assets permanecem intactos.`
      : 'Selecione uma ou mais faces no visualizador antes de aplicar o material por região.');
  }

  function undoRegionMaterial() {
    const undone = onUndoRegionMaterial?.() ?? false;
    setMessage(undone ? 'Última aplicação regional desfeita.' : 'Não há aplicação regional para desfazer.');
  }

  function restoreRegionMaterials() {
    const restored = onRestoreRegionMaterials?.() ?? 0;
    setMessage(restored > 0
      ? `${restored.toLocaleString('pt-BR')} faces voltaram aos materiais originais do GLB.`
      : 'Não há materiais regionais aplicados para restaurar.');
  }

  return <section className="studio3d-material" aria-label="Biblioteca de materiais PBR">
    <header><div><strong>Materiais PBR</strong><small>Selecione um material para aplicá-lo ao modelo inteiro ou às faces selecionadas.</small></div>
      <button type="button" className="secondary-button" onClick={newMaterial}>Novo material</button></header>
    <div className="studio3d-material__presets" role="list" aria-label="Materiais disponíveis">
      {materials.map((material) => <button type="button" key={material.id}
        className={draft?.id === material.id ? 'studio3d-material__preset studio3d-material__preset--active' : 'studio3d-material__preset'}
         aria-pressed={draft?.id === material.id} onClick={() => { setDraft(material); if (!selectingRegion) onApply(material); setMessage(null); }}>
        <MaterialSphere material={material} /><span>{material.name}</span>
      </button>)}
    </div>
    {draft && <div className="studio3d-material__editor" aria-label="Editar material PBR">
      <label>Nome<input value={draft.name} maxLength={80} onChange={(event) => update('name', event.currentTarget.value)} /></label>
      <label>Cor-base<input aria-label="Cor-base" type="color" value={draft.baseColor} onChange={(event) => update('baseColor', event.currentTarget.value)} /></label>
      <label>Metallic <output>{draft.metallic.toFixed(2)}</output><input aria-label="Metallic" type="range" min="0" max="1" step="0.01" value={draft.metallic} onChange={(event) => update('metallic', Number(event.currentTarget.value))} /></label>
      <label>Roughness <output>{draft.roughness.toFixed(2)}</output><input aria-label="Roughness" type="range" min="0" max="1" step="0.01" value={draft.roughness} onChange={(event) => update('roughness', Number(event.currentTarget.value))} /></label>
      <label>Emissive<input aria-label="Cor emissiva" type="color" value={draft.emissive} onChange={(event) => update('emissive', event.currentTarget.value)} /></label>
      <MaterialSphere material={draft} />
      <div className="studio3d-material__actions">
        <button type="button" className="secondary-button" onClick={saveDraft}>Salvar material</button>
        <button type="button" className="secondary-button" onClick={() => { onApply(draft); setMessage(`Prévia global de “${draft.name}” aplicada temporariamente.`); }}>Pré-visualizar modelo inteiro</button>
        <button type="button" className="secondary-button" onClick={() => { onApply(null); setMessage('Prévia global restaurada; as aplicações regionais, se houver, continuam ativas.'); }}>Restaurar prévia global</button>
      </div>
    </div>}
    {regionSelection && <section className="studio3d-material__region" aria-label="Materiais por região">
      <header><strong>Aplicação por região</strong><span>{regionSelection.selectedFaceCount.toLocaleString('pt-BR')} faces selecionadas</span></header>
      <p>Material escolhido: <strong>{draft?.name ?? 'nenhum'}</strong>. A aplicação afeta somente as faces selecionadas no visualizador.</p>
      <div className="studio3d-material__region-actions">
        <button type="button" className="secondary-button" disabled={!draft || regionSelection.selectedFaceCount === 0} onClick={applyToSelectedFaces}>Aplicar às faces selecionadas</button>
        <button type="button" className="secondary-button" disabled={!regionSelection.canUndoRegionMaterial} onClick={undoRegionMaterial}>Desfazer aplicação</button>
        <button type="button" className="secondary-button" disabled={regionSelection.assignedFaceCount === 0} onClick={restoreRegionMaterials}>Restaurar materiais originais</button>
      </div>
      <small>{regionSelection.assignedFaceCount.toLocaleString('pt-BR')} face(s) com material regional temporário. Nada é salvo no GLB ou nos Assets.</small>
    </section>}
    <small>Prévia global e atribuições regionais são temporárias. Salvar material guarda apenas o preset PBR nesta biblioteca local.</small>
    {message && <p role="status">{message}</p>}
  </section>;
}
