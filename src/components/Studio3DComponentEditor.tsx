import { useEffect, useMemo, useState } from 'react';
import { Euler, Quaternion, Vector3 } from 'three';
import type { Studio3DComponentDefinition, Studio3DComponentType, Studio3DGeometryNodeBinding } from '../types';
import { validateStudio3DComponentBindings } from '../services/studio3d-asset-contracts';
import {
  createStudio3DComponentDefinition, reparentStudio3DComponent, studio3DComponentGlobalMatrices,
} from '../services/studio3d-components';

const componentTypes: readonly { value: Studio3DComponentType; label: string }[] = [
  { value: 'body', label: 'Carroceria' }, { value: 'wheel', label: 'Roda' },
  { value: 'steering', label: 'Direção' }, { value: 'suspension', label: 'Suspensão' },
  { value: 'aerodynamic', label: 'Aerodinâmica' }, { value: 'exhaust', label: 'Escape' },
  { value: 'mechanical', label: 'Mecânico' }, { value: 'anatomical', label: 'Anatômico' },
  { value: 'creature_part', label: 'Parte de criatura' }, { value: 'robotic', label: 'Robótico' },
  { value: 'structural', label: 'Estrutural' }, { value: 'object_part', label: 'Parte de objeto' },
  { value: 'joint', label: 'Articulação' }, { value: 'other', label: 'Outro' },
];

interface Studio3DComponentEditorProps {
  assetId: string;
  nodes: readonly Studio3DGeometryNodeBinding[];
  components: readonly Studio3DComponentDefinition[];
  savedComponents: readonly Studio3DComponentDefinition[];
  onChange: (components: Studio3DComponentDefinition[]) => void;
  onSave: () => void;
  disabled?: boolean;
  saving?: boolean;
  error?: string | null;
}

type VectorField = 'position' | 'scale' | 'pivot' | 'movementAxis';

function updateVector(
  components: readonly Studio3DComponentDefinition[],
  componentId: string,
  field: VectorField,
  axis: 0 | 1 | 2,
  value: number,
): Studio3DComponentDefinition[] {
  return components.map((component) => {
    if (component.id !== componentId) return component;
    const source = field === 'movementAxis' ? component.movementAxis ?? [0, 0, 0] : component[field];
    const next = [...source] as [number, number, number];
    next[axis] = value;
    return { ...component, [field]: next } as Studio3DComponentDefinition;
  });
}

function componentDepth(component: Studio3DComponentDefinition, byId: ReadonlyMap<string, Studio3DComponentDefinition>): number {
  let depth = 0;
  let parent = component.parentComponentId;
  while (parent) {
    depth += 1;
    parent = byId.get(parent)?.parentComponentId ?? null;
  }
  return depth;
}

export function Studio3DComponentEditor({
  assetId, nodes, components, savedComponents, onChange, onSave, disabled = false, saving = false, error = null,
}: Studio3DComponentEditorProps) {
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [newNodeId, setNewNodeId] = useState('');
  const [newComponentName, setNewComponentName] = useState('');
  const [newComponentType, setNewComponentType] = useState<Studio3DComponentType>('object_part');
  const [newParentId, setNewParentId] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const selected = components.find((component) => component.id === selectedComponentId) ?? components[0] ?? null;
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const componentsById = useMemo(() => new Map(components.map((component) => [component.id, component])), [components]);
  const assignedNodeIds = useMemo(() => new Set(components.flatMap((component) => component.geometryNodeIds)), [components]);
  const availableNodes = nodes.filter((node) => node.assignable && !assignedNodeIds.has(node.id) && node.center !== null);
  const unsupportedNodes = nodes.filter((node) => node.reason);
  const validBindings = validateStudio3DComponentBindings(components, nodes, assetId);
  const isDirty = JSON.stringify(components) !== JSON.stringify(savedComponents);
  const globalMatrix = useMemo(() => {
    if (!selected || !validBindings) return null;
    try { return studio3DComponentGlobalMatrices(components).get(selected.id) ?? null; }
    catch { return null; }
  }, [components, selected, validBindings]);
  const globalPosition = globalMatrix ? new Vector3().setFromMatrixPosition(globalMatrix) : null;
  const globalMatrixText = globalMatrix
    ? globalMatrix.elements.map((value) => Number(value.toFixed(5)).toString()).join('  ')
    : '';

  useEffect(() => {
    if (selectedComponentId && !components.some((component) => component.id === selectedComponentId)) {
      setSelectedComponentId(components[0]?.id ?? null);
    }
  }, [components, selectedComponentId]);
  useEffect(() => {
    if (!newNodeId || !availableNodes.some((node) => node.id === newNodeId)) setNewNodeId(availableNodes[0]?.id ?? '');
  }, [availableNodes, newNodeId]);
  useEffect(() => {
    if (newParentId && !components.some((component) => component.id === newParentId)) setNewParentId('');
  }, [components, newParentId]);

  const addComponent = () => {
    const node = nodesById.get(newNodeId);
    if (!node?.assignable || !node.center) return;
    const name = newComponentName.trim() || node.name;
    const componentId = `component.${crypto.randomUUID()}`;
    try {
      const created = createStudio3DComponentDefinition({
        id: componentId, name, componentType: newComponentType, geometryNodeId: node.id,
        parentComponentId: newParentId || null, nodeCenter: node.center, currentComponents: components,
      });
      onChange([...components, created]);
      setSelectedComponentId(componentId);
      setNewComponentName('');
      setLocalError(null);
    } catch (reason) {
      setLocalError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const linkNodeToSelected = () => {
    if (!selected || !newNodeId) return;
    onChange(components.map((component) => component.id === selected.id
      ? { ...component, geometryNodeIds: [...component.geometryNodeIds, newNodeId] }
      : component));
    setLocalError(null);
  };

  const updateComponent = (componentId: string, update: (component: Studio3DComponentDefinition) => Studio3DComponentDefinition) => {
    onChange(components.map((component) => component.id === componentId ? update(component) : component));
    setLocalError(null);
  };

  const changeParent = (component: Studio3DComponentDefinition, parentId: string) => {
    try {
      onChange(reparentStudio3DComponent(components, component.id, parentId || null));
      setLocalError(null);
    } catch (reason) {
      setLocalError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const changeRotation = (component: Studio3DComponentDefinition, axis: 0 | 1 | 2, degrees: number) => {
    const euler = new Euler().setFromQuaternion(new Quaternion(...component.orientationQuaternion), 'XYZ');
    const radians = degrees * Math.PI / 180;
    if (axis === 0) euler.x = radians;
    else if (axis === 1) euler.y = radians;
    else euler.z = radians;
    const quaternion = new Quaternion().setFromEuler(euler).normalize();
    updateComponent(component.id, (current) => ({ ...current, orientationQuaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w] }));
  };

  const editVector = (component: Studio3DComponentDefinition, field: VectorField, axis: 0 | 1 | 2, rawValue: string) => {
    const value = Number(rawValue);
    if (!Number.isFinite(value)) return;
    if (field === 'movementAxis' && component.movementAxis === null) {
      updateComponent(component.id, (current) => ({ ...current, movementAxis: [0, 0, 0] }));
    }
    onChange(updateVector(components, component.id, field, axis, value));
  };

  const renderVector = (component: Studio3DComponentDefinition, field: VectorField, label: string, values: readonly number[], disabledField = false) => <fieldset className="studio3d-components__vector">
    <legend>{label}</legend>
    {(['X', 'Y', 'Z'] as const).map((axisLabel, index) => <label key={axisLabel}><span>{axisLabel}</span><input
      type="number" step={field === 'scale' ? '0.05' : '0.01'} min={field === 'scale' ? '0.00001' : undefined}
      aria-label={`${label} ${axisLabel}`} disabled={disabled || disabledField}
      value={Number(values[index] ?? 0).toFixed(4)} onChange={(event) => editVector(component, field, index as 0 | 1 | 2, event.currentTarget.value)}
    /></label>)}
  </fieldset>;

  return <section className="studio3d-components" aria-label="Estrutura editável de componentes GLB" data-model-asset-id={assetId}>
    <header className="studio3d-components__header">
      <div><strong>Componentes vinculados à geometria</strong><small>Transformações no GLB selecionado · bytes do Asset preservados</small></div>
      <button type="button" className="secondary-button" disabled={disabled || saving || !isDirty || !validBindings} onClick={onSave}>
        {saving ? 'Salvando…' : isDirty ? 'Salvar estrutura' : 'Estrutura salva'}
      </button>
    </header>
    {nodes.length === 0 && <p className="studio3d-components__empty" role="status">Carregando nós reais do GLB…</p>}
    {nodes.length > 0 && <div className="studio3d-components__add">
      <label><span>Nó GLB disponível</span><select aria-label="Nó GLB disponível" value={newNodeId} onChange={(event) => setNewNodeId(event.currentTarget.value)} disabled={disabled || availableNodes.length === 0}>
        {availableNodes.map((node) => <option key={node.id} value={node.id}>{node.name} · {node.id}</option>)}
        {availableNodes.length === 0 && <option value="">Todos os nós de malha estão vinculados</option>}
      </select></label>
      <label><span>Nome da peça</span><input aria-label="Nome do novo componente" value={newComponentName} onChange={(event) => setNewComponentName(event.currentTarget.value)} disabled={disabled || availableNodes.length === 0} maxLength={120} placeholder="Nome do componente" /></label>
      <label><span>Tipo</span><select aria-label="Tipo do novo componente" value={newComponentType} onChange={(event) => setNewComponentType(event.currentTarget.value as Studio3DComponentType)} disabled={disabled || availableNodes.length === 0}>
        {componentTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
      </select></label>
      <label><span>Componente-pai</span><select aria-label="Pai do novo componente" value={newParentId} onChange={(event) => setNewParentId(event.currentTarget.value)} disabled={disabled || availableNodes.length === 0}>
        <option value="">Raiz do modelo</option>
        {components.map((component) => <option key={component.id} value={component.id}>{component.name}</option>)}
      </select></label>
      <button type="button" className="secondary-button" disabled={disabled || !newNodeId} onClick={addComponent}>Criar componente</button>
      {selected && <button type="button" className="secondary-button" disabled={disabled || !newNodeId} onClick={linkNodeToSelected}>Vincular nó à peça selecionada</button>}
    </div>}
    {unsupportedNodes.length > 0 && <details className="studio3d-components__unsupported"><summary>{unsupportedNodes.length} nó(s) não podem ser componentes independentes neste P0</summary>
      {unsupportedNodes.map((node) => <small key={node.id}>{node.name} · {node.reason}</small>)}
    </details>}
    {components.length > 0 && <div className="studio3d-components__layout">
      <nav className="studio3d-components__tree" aria-label="Hierarquia de componentes">
        <strong>Hierarquia</strong>
        {components.map((component) => <button key={component.id} type="button"
          className={selected?.id === component.id ? 'studio3d-components__tree-item studio3d-components__tree-item--active' : 'studio3d-components__tree-item'}
          style={{ paddingInlineStart: `${10 + componentDepth(component, componentsById) * 16}px` }}
          aria-pressed={selected?.id === component.id} disabled={disabled}
          onClick={() => setSelectedComponentId(component.id)}>
          <span>{component.name}</span><small>{component.geometryNodeIds.length} nó(s)</small>
        </button>)}
      </nav>
      {selected && <div className="studio3d-components__properties">
        <label className="studio3d-components__field"><span>Nome</span><input aria-label="Nome do componente selecionado" value={selected.name} maxLength={120} disabled={disabled} onChange={(event) => updateComponent(selected.id, (current) => ({ ...current, name: event.currentTarget.value }))} /></label>
        <label className="studio3d-components__field"><span>Tipo</span><select aria-label="Tipo do componente selecionado" value={selected.componentType} disabled={disabled} onChange={(event) => updateComponent(selected.id, (current) => ({ ...current, componentType: event.currentTarget.value as Studio3DComponentType }))}>
          {componentTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
        </select></label>
        <label className="studio3d-components__field"><span>Pai · transforms locais relativos ao pai</span><select aria-label="Componente-pai selecionado" value={selected.parentComponentId ?? ''} disabled={disabled} onChange={(event) => changeParent(selected, event.currentTarget.value)}>
          <option value="">Raiz do modelo</option>
          {components.filter((component) => component.id !== selected.id).map((component) => <option key={component.id} value={component.id}>{component.name}</option>)}
        </select></label>
        <div className="studio3d-components__grid">
          {renderVector(selected, 'position', 'Origem / posição local ao pai', selected.position)}
          {renderVector(selected, 'scale', 'Escala local', selected.scale)}
          {renderVector(selected, 'pivot', 'Pivô no espaço local do componente', selected.pivot)}
          <fieldset className="studio3d-components__vector">
            <legend>Rotação local · graus XYZ</legend>
            {(['X', 'Y', 'Z'] as const).map((axis, index) => {
              const euler = new Euler().setFromQuaternion(new Quaternion(...selected.orientationQuaternion), 'XYZ');
              const degrees = (index === 0 ? euler.x : index === 1 ? euler.y : euler.z) * 180 / Math.PI;
              return <label key={axis}><span>{axis}</span><input type="number" step="1" aria-label={`Rotação local ${axis} em graus`} disabled={disabled} value={Number(degrees.toFixed(2))} onChange={(event) => {
                const value = Number(event.currentTarget.value);
                if (Number.isFinite(value)) changeRotation(selected, index as 0 | 1 | 2, value);
              }} /></label>;
            })}
          </fieldset>
        </div>
        <label className="studio3d-components__field"><span>Tipo de movimento · metadado, sem simulação</span><select aria-label="Tipo de movimento do componente" value={selected.motionType} disabled={disabled} onChange={(event) => {
          const motionType = event.currentTarget.value as Studio3DComponentDefinition['motionType'];
          updateComponent(selected.id, (current) => ({ ...current, motionType, movementAxis: motionType === 'fixed' ? null : current.movementAxis ?? [1, 0, 0] }));
        }}>
          <option value="fixed">Fixo</option><option value="rotation">Rotação</option><option value="translation">Translação</option><option value="custom">Personalizado</option>
        </select></label>
        {renderVector(selected, 'movementAxis', 'Eixo no espaço local do componente', selected.movementAxis ?? [1, 0, 0], selected.motionType === 'fixed')}
        <div className="studio3d-components__node-list"><strong>Nós GLB vinculados</strong>
          <small>Origem geométrica de referência no espaço local GLB: {selected.geometryOrigin.map((value) => value.toFixed(4)).join(', ')}</small>
          {selected.geometryNodeIds.map((nodeId) => <small key={nodeId}>{nodesById.get(nodeId)?.name ?? 'Nó indisponível'} · <code>{nodeId}</code></small>)}
        </div>
        {globalPosition && <details className="studio3d-components__global"><summary>Transform global derivado · modelo GLB</summary>
          <small>Origem global: {globalPosition.toArray().map((value) => value.toFixed(4)).join(', ')}</small>
          <code>{globalMatrixText}</code>
        </details>}
        <button type="button" className="secondary-button" disabled={disabled || components.some((component) => component.parentComponentId === selected.id)} onClick={() => {
          onChange(components.filter((component) => component.id !== selected.id));
          setSelectedComponentId(components.find((component) => component.id !== selected.id)?.id ?? null);
        }}>Remover componente-folha</button>
        {components.some((component) => component.parentComponentId === selected.id) && <small>Remova ou reassocie os componentes-filho antes de remover esta peça.</small>}
      </div>}
    </div>}
    {components.length === 0 && nodes.length > 0 && <p className="studio3d-components__empty">Crie componentes e associe cada um a nós reais do GLB. A estrutura é salva separadamente por Asset ID/SHA-256.</p>}
    {!validBindings && components.length > 0 && <p className="studio3d-components__error" role="alert">Há vínculo GLB ausente/duplicado, sobreposição de nós ou referência de hierarquia inválida. Corrija antes de salvar.</p>}
    {(localError || error) && <p className="studio3d-components__error" role="alert">{localError ?? error}</p>}
    <small className="studio3d-components__coordinates">Referenciais: posição e origem em espaço local do pai; pivô e eixo em espaço local do componente; transforms globais derivados da hierarquia. Nenhuma física é simulada.</small>
  </section>;
}
