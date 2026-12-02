# Normandy Estúdio 3D — princípios para componentes, pivôs e movimento

**Status:** conhecimento de engenharia reutilizável para orientar o roadmap do modelador. Este documento registra princípios; não declara funcionalidades implementadas, não altera contratos de importação/exportação e não habilita física, rigging ou animação.

## Origem e limite da referência

Esta síntese foi preparada por leitura somente leitura dos documentos locais do RIFFSHOT RACING V2:

- `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles\docs\vehicle-engineering\motor-rock-architecture.md`
- `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles\docs\vehicle-engineering\reusable-principles-and-tools.md`
- `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles\docs\vehicle-engineering\asset-inventory-and-blender-pipeline.md`

O código, os assets e as configurações do Motor Rock são exemplos de uma integração específica. Seus valores e formatos não são contratos da Normandy e não foram copiados ou alterados.

## Princípios reutilizáveis para o modelador universal

### 1. Separar geometria visual, montagem e comportamento

- Uma malha renderizável não define automaticamente collider, rodas físicas, pontos de suspensão, centro de massa ou comportamento de movimento.
- Componentes devem poder ter identidade própria e transformações independentes, enquanto o asset mantém uma hierarquia explícita de pai/filho.
- Montagens e attachments devem ser representados por pontos/sockets com identidade e transformação local próprios; sua existência não deve depender de faces, nomes de material ou posição inferida da malha.
- Parâmetros de física e simulação devem permanecer em contratos separados da geometria. Alterar a forma visual não deve recalibrar silenciosamente colisão, massa, suspensão, direção ou dirigibilidade.

### 2. Tornar transformações e pivôs dados explícitos

Para cada componente ou ponto de montagem, registrar e validar:

- sistema de coordenadas, handedness, unidade, eixo para cima e eixo longitudinal;
- transformação local (posição, rotação e escala) e transformação mundial resultante;
- pivô/origem do componente, eixo local de rotação e ponto de fixação;
- pai na hierarquia, ordem dos filhos quando semântica, e convenção de espelhamento;
- transformação de conversão aplicada na importação/exportação.

Não colapsar transformações parecidas apenas porque seus nomes ou valores coincidem. Preservar separadamente transformações da carroceria, offsets de apresentação, AABB/collider e centro de massa. A normalização de escala ou a aplicação de transforms deve ser uma decisão explícita e validada por round-trip.

### 3. Modelar peças móveis como componentes, sem presumir simulação

- Rodas, hélices, portas, asas móveis, braços e acessórios articulados são bons exemplos de componentes que precisam de pivô e transform próprios.
- Um contrato de componente móvel pode descrever tipo de movimento, eixo local, pivô, limites e estado/pose de apresentação; isso só descreve a estrutura. Não implica que exista rig, animação ou física executável.
- Peças repetidas devem ter IDs estáveis e ordem explícita quando ela tiver semântica no destino. A UI universal não deve presumir que os primeiros índices são rodas dianteiras, esterçam ou recebem uma configuração específica.
- Uma roda visual pode ter mesh, eixo/pivô e offset de apresentação próprios; o ponto de contato, raio físico, curso de suspensão e estado de esterço pertencem a contratos de simulação separados.

### 4. Preservar hierarquia e attachments entre formatos

- Importadores devem preservar objetos, nomes/IDs estáveis, pais, transforms locais, pivôs, materiais e attachments suportados pelo formato.
- Exportadores devem declarar capacidades e perdas do formato de destino. Se ele não suportar hierarquia, pivôs nomeados, sockets, animação, materiais ou múltiplos subsets, apresentar a limitação antes de achatar ou descartar dados.
- Armazenar a fonte editável separadamente dos formatos derivados e evitar sobrescrever o original durante conversões.
- Materiais e grupos de faces são mapeamentos do renderer/destino; não devem ser usados como substitutos universais para identidade de componente.

### 5. Validar a montagem antes de validar gameplay

Para fluxos de intercâmbio e revisão, comparar antes/depois e conferir pelo menos:

- contagem/identidade de componentes e integridade da hierarquia;
- transforms, pivôs, eixos, escala, limites e pontos de fixação;
- bounds/AABB visual e correspondência entre peças montadas;
- índices, atributos de vértice, grupos/subsets e topologia conforme as capacidades do formato;
- round-trip no importer/exporter ou viewer real do destino, em cópias isoladas.

Uma malha que abre no viewer não prova preservação de pivôs, montagem, colisão ou comportamento. O resultado deve distinguir inspeção visual, validação estrutural e validação em runtime.

## O que é específico do Motor Rock e não deve ser generalizado

| Evidência da integração Motor Rock | Tratamento na Normandy universal |
| --- | --- |
| Roda tem mesh/ator gráfico e `WheelShape` PhysX separados; posição vem de coordenadas XYZ externas. | Reutilizar a separação visual/física, não a API PhysX nem o formato de coordenadas. |
| Ordem das triplas de roda tem semântica no loader: índices 0–1 são marcados como direcionáveis/front; posições restantes são classificadas como traseiras. | Preservar ordem quando o formato de origem a define; não impor essa regra a outros veículos ou formatos. |
| `wheelRadius` pode ser explícito ou inferido de metade da extensão X do AABB visual quando zero; há offsets e espelhamento específicos. | Não derivar raio, esterço, espelhamento nem offsets para o modelador sem contrato explícito do destino. |
| `bodyOffsetModel`, `bodyScaleModel`, `bodyAABB`, `bodyScale`, `bodyOffset` e `centerMassPos` são campos distintos; o corpo usa `BoxShape` e rodas usam shapes próprios. | Manter dimensões de render, transformações, collider e centro de massa independentes; não reproduzir nomes ou valores. |
| PhysX 2.8.3, `NxWheelShape`, suspensão, molas, amortecimento, aderência e callbacks são detalhes do jogo. | Não incluir constantes ou pressupostos de física Motor Rock em contratos universais. |
| Armas usam `Garage::PlaceSlot`/`PlaceItem` com offsets e rotações; não são ossos ou sockets armazenados na malha R3D. | Reutilizar o princípio de attachments externos, mas modelar sockets de forma genérica e sem semântica de arma. |
| R3D lido pelo loader é estático: posição, normal, UV0 opcional, índices e grupos `mathId`; não há suporte visível a bones, skin weights, sockets ou animação. `SaveToStream` não exporta. | Tratar R3D como formato legado específico; não usá-lo como formato interno universal nem presumir exportação Blender→R3D. |
| Convenções completas de unidades, handedness, eixos, origem, escala e winding ainda exigem confirmação empírica. | Exigir metadados e validação por formato; nunca presumir que convenções Motor Rock sejam globais. |

## Aplicação ao roadmap do Estúdio 3D

- **Etapa 1/8:** o contrato já documenta componentes independentes, hierarquia, transformações, pivôs e tipo/eixo de movimento. Esses campos são descrições estruturais; não significam que o app crie peças separadas, rig ou simulação.
- **Etapa 2/8:** aproveitar as distinções acima nas avaliações de reconstrução e correção localizada: identificar a peça e suas conexões sem alterar componentes adjacentes; preservar o GLB-fonte; registrar referências e validar o resultado estruturalmente e no viewer.
- **Etapas posteriores:** ao planejar edição/exportação, incluir preservação de pivôs/hierarquia, inspeção de attachments e aviso de perdas por formato antes de adicionar comportamento móvel ou física. Cada novo formato precisa de contrato e validação próprios.

Este documento não aprova mudança de escopo, migração de dados, inferência, implementação de física, integração com Motor Rock ou avanço de etapa.
