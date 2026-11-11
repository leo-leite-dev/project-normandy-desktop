import { Box, Camera, ChevronDown, FileUp, ImagePlus, Maximize2, Sparkles, WandSparkles } from 'lucide-react';

export function Model3DWorkspace({ project }: { project: string }) {
  return <section className="model3d-workspace" aria-label="Modelos 3D">
    <header className="model3d-workspace__header">
      <div><span className="model3d-workspace__icon"><Box size={22} /></span><div><h1>Modelos 3D</h1><p>Prepare referências e organize modelos do projeto.</p></div></div>
      <div className="model3d-workspace__actions"><button type="button" className="secondary-button" disabled title="Histórico 3D ainda indisponível">Histórico</button><button type="button" className="secondary-button" disabled title="Importação 3D ainda indisponível"><FileUp size={13} /> Importar 3D</button><button type="button" className="secondary-button" disabled title="Configurações 3D ainda indisponíveis">Configurações</button></div>
    </header>

    <nav className="model3d-workspace__tabs" aria-label="Área de Modelos 3D">
      <button type="button" className="model3d-workspace__tab model3d-workspace__tab--active" aria-current="page"><Sparkles size={14} /> Preparar modelo</button>
      <button type="button" className="model3d-workspace__tab" disabled title="A biblioteca 3D ainda não está disponível"><Box size={14} /> Meus modelos</button>
      <span>Prévia e geração 3D indisponíveis</span>
    </nav>

    <div className="model3d-workspace__body">
      <section className="model3d-workspace__form" aria-label="Preparação de modelo 3D">
        <label htmlFor="model3d-prompt"><strong><WandSparkles size={14} /> Descrição do modelo</strong><textarea id="model3d-prompt" disabled maxLength={1500} placeholder="A preparação de prompts 3D será habilitada quando o recurso estiver disponível." /><small>Até 1.500 caracteres · geração ainda indisponível</small></label>
        <div className="model3d-workspace__references"><strong><ImagePlus size={14} /> Referências (opcional)</strong><button type="button" className="model3d-workspace__reference-add" disabled title="Seleção de referências 3D ainda indisponível"><ImagePlus size={17} /><span>Adicionar referência</span></button><small>Arquivos de referência permanecem disponíveis na seção Assets.</small></div>
        <label><strong>Estilo / finalidade</strong><select disabled defaultValue=""><option value="">Indisponível nesta versão</option></select></label>
        <div className="model3d-workspace__formats"><strong>Formato de saída</strong><div>{['GLB', 'GLTF', 'OBJ', 'FBX'].map((format) => <button type="button" key={format} disabled aria-pressed="false">{format}</button>)}</div></div>
        <button type="button" className="model3d-workspace__advanced" disabled><ChevronDown size={13} /> Opções avançadas indisponíveis</button>
        <button type="button" className="model3d-workspace__generate" disabled aria-disabled="true"><Sparkles size={15} /> Gerar modelo 3D · indisponível</button>
      </section>

      <section className="model3d-workspace__preview" aria-label="Pré-visualização 3D">
        <header><strong><Box size={15} /> Pré-visualização</strong><span>DESABILITADA</span></header>
        <div className="model3d-workspace__viewport" role="img" aria-label="Visualizador 3D ainda indisponível">
          <div className="model3d-workspace__grid" />
          <div className="model3d-workspace__placeholder"><Box size={54} strokeWidth={1.2} /><strong>Nenhum modelo carregado</strong><small>Importação, geração e visualização 3D ainda não estão implementadas.</small></div>
          <div className="model3d-workspace__viewport-tools"><button type="button" disabled aria-label="Tela cheia indisponível"><Maximize2 size={13} /></button><button type="button" disabled aria-label="Captura indisponível"><Camera size={13} /></button></div>
        </div>
        <div className="model3d-workspace__context"><strong>Projeto ativo</strong><code title={project}>{project || 'Nenhum projeto selecionado'}</code><small>Modelos existentes permanecem intactos. Use Assets para visualizar informações, importar e copiar arquivos GLB/GLTF.</small></div>
      </section>
    </div>
  </section>;
}
