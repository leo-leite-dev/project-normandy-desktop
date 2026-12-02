# RIFFSHOT RACING V2 — Checklist de fidelidade mecânica ao Motor Rock

**Data da revisão:** 30/11/2026
**Destino:** Normandy Desktop — Estúdio 3D (`dev/3d`) e integração RIFFSHOT RACING V2 (`feature/vehicles-3d`)
**Objetivo:** produzir modelos visuais novos que utilizem **o comportamento mecânico original do veículo-base do Motor Rock**, sem reimplementar nem alterar física, dirigibilidade, IA ou regras de jogo.
**Fora do escopo:** fidelidade estética às imagens de conceito. Este documento trata de **comportamento, estrutura e integração mecânica**.

## Como interpretar este checklist

- **[x] CONHECIMENTO:** a Normandy **já documentou** o funcionamento a partir de código, arquivos ou experimentos. **Não significa** que a funcionalidade esteja implementada no Estúdio 3D nem validada dinamicamente.
- **[x] ESTÚDIO EXISTENTE:** capacidade efetivamente relatada como disponível no Estúdio 3D.
- **[ ] ESTÚDIO:** recurso ainda não implementado ou não demonstrado no Estúdio 3D.
- **[ ] INTEGRAÇÃO:** trabalho a comprovar no adaptador Motor Rock/RIFFSHOT V2; não é responsabilidade da modeladora universal simular física.
- **[ ] TESTE:** validação necessária no jogo real. O fato de existir no código não basta para marcar o teste como concluído.
- **PARCIAL / ESPECÍFICO:** indicar quando a documentação cobre um único carro, uma versão, um caminho do código ou um experimento limitado.

**Princípio inegociável:** substituir **aparência/peças visuais**, preservando para o mesmo cadastro-base os dados de motor, transmissão, controle, direção, rodas, suspensão, atrito, massa, centro de massa, colisores, dano, armas, IA, upgrades e saves. Se a nova geometria não couber no contrato mecânico, **não ajustar a física automaticamente**: registrar a incompatibilidade para decisão.

## 0. Panorama imediato

| Sistema | Conhecimento já registrado | Estúdio 3D hoje | Equivalência no jogo |
|---|---|---|---|
| Carroceria, rodas e hierarquia | Sim: nós e objetos independentes montados pelo código Motor Rock | Contrato de componentes existe; vínculo real ao GLB **não** | Não comprovada para novo modelo |
| Pivôs, eixos, posições das rodas | Parcial a bom: XYZ, offsets, transformações e exemplo Marauder | Metadados tipados existem; edição/montagem executável **não** | Pendente |
| Rolagem e esterçamento das rodas | Sim: sincronização pelo `CarWheel::PxSyncWheel` | Não precisa recriar a física; falta preparar/validar as peças | Pendente |
| Suspensão | Sim: `NxWheelShapeDesc`, curso, mola e amortecedor | Não há simulação de suspensão no Estúdio; **não é requisito** para manter a original | Sem medição pareada |
| Derrapagem, contato e aderência | Parcial: slip, contato e lógica original identificados | A modeladora não deve gerar nova física de pneus | Sem medição pareada |
| Massa, COM, collider e inclinação | Sim: `CarDesc`, `NxBody`, `BoxShape`; inclinações não medidas | É necessário preservar o contrato externo | Sem medição pareada |
| Motor, freio, transmissão e dirigibilidade | Rotinas identificadas; alguns detalhes ainda exigem rastreio específico | Fora da simulação do Estúdio | Sem comparação quantitativa |
| Armas, danos, IA e upgrades | Contratos gerais documentados; testes completos pendentes | Preparar folgas e interfaces visuais; não reprogramar gameplay | Pendente |
| Blender ↔ R3D | **Demonstrado parcialmente** em uma malha estática de um grupo | Sem exportador universal comprovado | Garagem validada; física não |
| Testes de corrida | Sequências de input parciais no original e convertido | Inspeção GLB disponível, não é teste de corrida | **Parcial; aceite mecânico bloqueado** |

**Conclusão do panorama:** já sabemos bastante sobre **como o Motor Rock funciona**. Ainda não demonstramos que o **Estúdio 3D prepara automaticamente** um veículo compatível nem que um carro visualmente novo **preserva toda a dinâmica** em corrida.

---

## 1. Estrutura e montagem do veículo

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** o Motor Rock separa a malha estática da carroceria, o ator gráfico, o ator físico e os objetos de roda.
- [x] **CONHECIMENTO:** rodas usam objetos gráficos filhos do carro; a hierarquia de movimento é montada pelo código, não por rig esquelético dentro do R3D.
- [x] **CONHECIMENTO:** posições das rodas são lidas de XYZ ordenado; offsets e transformações de apresentação são distintos dos parâmetros físicos.
- [x] **CONHECIMENTO:** slots de armas/acessórios têm posições, rotações e offsets externos ao R3D.

### Falta implementar/preparar

- [ ] **ESTÚDIO:** vincular cada `geometryNodeId` a um nó/objeto de geometria **real e verificável** no GLB.
- [ ] **ESTÚDIO:** montar e visualizar hierarquia executável carroceria → peças/rodas com transformações independentes.
- [ ] **ESTÚDIO:** criar, editar e validar origem, escala, orientação, pivô e eixo de movimento de cada peça real.
- [ ] **INTEGRAÇÃO:** compatibilizar carroceria e rodas exportadas com a montagem nativa do cadastro-base e seus slots, sem alterar a configuração funcional.
- [ ] **TESTE:** comprovar que nenhuma peça recebe translação/rotação duplicada ou errada quando o Motor Rock a anima.

## 2. Rodas, direção e movimento dos eixos

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** cada roda convencional tem `CarWheel`, `WheelShape` e estado de contato próprios.
- [x] **CONHECIMENTO:** `CarWheel::PxSyncWheel` sincroniza pose/deslocamento de suspensão e rotações visuais de esterço/rolagem.
- [x] **CONHECIMENTO:** no loader examinado, índices de roda `0` e `1` são dianteiros/direcionáveis; a ordem XYZ é semanticamente importante.
- [x] **CONHECIMENTO:** há espelhamento visual para uma lateral e possíveis `wheelOffsetModel`; pivô gráfico e ponto de contato não são equivalentes.
- [x] **CONHECIMENTO:** raio físico pode vir do `wheelRadius` configurado ou, como fallback, ser inferido do AABB da malha visual.

### Falta implementar/preparar e testar

- [ ] **ESTÚDIO:** garantir quatro componentes de roda reais e independentes, quando exigidos pelo veículo escolhido.
- [ ] **ESTÚDIO:** validar centros e eixos locais de rotação, sem inverter orientação nas rodas espelhadas.
- [ ] **INTEGRAÇÃO:** mapear malha de roda dianteira/traseira, pontos XYZ, offset e transformações nativos, preservando raio e contato físico.
- [ ] **INTEGRAÇÃO:** garantir que o corpo visual não contenha rodas duplicadas que entrem em conflito com as rodas animadas nativas.
- [ ] **TESTE:** conferir rotação das quatro rodas, esterçamento das dianteiras, rolagem durante esterço, posicionamento ao virar, saltar e colidir.
- [ ] **TESTE:** medir/descrever as diferenças entre centro visual, ponto de montagem, ponto de contato e raio original/novo; **zero alteração física involuntária**.
- [ ] **PENDÊNCIA DE CONHECIMENTO:** a animação visual de braços de suspensão, semi-eixos e direção **não foi comprovada** como recurso universal dos carros originais. Se forem acrescentados ao visual, precisarão de lógica de animação específica, sem modificar a física.

## 3. Suspensão e reação do veículo

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** `NxWheelShapeDesc` contempla curso, mola, amortecedor, raio, pose e parâmetros ligados ao contato.
- [x] **CONHECIMENTO:** há deslocamento de suspensão usado para atualizar a apresentação das rodas.
- [x] **CONHECIMENTO:** o perfil de suspensão pertence ao veículo-base, não à malha R3D.

### Falta implementar/preparar e testar

- [ ] **INTEGRAÇÃO:** congelar valores de curso, mola, amortecedor, raio e demais parâmetros do carro-base; não recalibrar para o novo visual.
- [ ] **ESTÚDIO:** oferecer verificação geométrica de folga da roda nos extremos de compressão/extensão, sem pretender simular a física.
- [ ] **TESTE:** verificar compressão/extensão por roda em terreno irregular e obstáculos.
- [ ] **TESTE:** comparar comportamento em frenagem/aceleração e curvas, inclusive inclinação de carroceria e transferência de carga observável.
- [ ] **TESTE:** comparar salto, perda de contato, aterrissagem, oscilação e recuperação da suspensão.
- [ ] **TESTE:** confirmar ausência de penetração visual inadequada das rodas na carroceria no curso funcional original.

## 4. Derrapagem, pneus, contato e aderência

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** o código acompanha slip longitudinal/lateral, contato e limites de carga; o jogo usa esses estados em efeitos de condução.
- [x] **CONHECIMENTO:** material físico, fricção, transmissão/tração e comportamento de pneus não são propriedades da malha decorativa.
- [x] **CONHECIMENTO — PARCIAL:** funções e campos existem, mas a equivalência quantitativa de drift/aderência **não foi demonstrada** nos experimentos realizados.

### Falta implementar/preparar e testar

- [ ] **INTEGRAÇÃO:** preservar materiais físicos, dados de contato, perfil de tração/driveline e todas as rotinas originais; não adicionar assistência de estabilidade ou drift.
- [ ] **TESTE:** comparar deriva lateral nas curvas, perda de aderência, recuperação e trajetória sob comandos iguais.
- [ ] **TESTE:** comparar slip longitudinal sob aceleração e frenagem.
- [ ] **TESTE:** confirmar que rastros, fumaça e demais efeitos continuem acionados pelos estados originais da física, sem mudanças funcionais.
- [ ] **TESTE:** comparar aderência em superfícies/condições relevantes do jogo.
- [ ] **PENDÊNCIA DE CONHECIMENTO:** rastrear eventuais casos especiais de transmissão, atrito e materiais por veículo antes de declarar cobertura completa do catálogo.

## 5. Carroceria, massa, centro de massa e colisões

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** o cadastro `CarDesc` separa `bodyScaleModel`/`bodyOffsetModel` dos campos físicos `bodyAABB`, `bodyScale`, `bodyOffset`, massa e centro de massa.
- [x] **CONHECIMENTO:** no caminho de carro convencional examinado, o collider é `BoxShape`; não é automaticamente uma malha de triângulos da carroceria.
- [x] **CONHECIMENTO:** **atenção ao fallback:** sem `bodyAABB` explícito, o loader pode estimar collider pelo AABB visual. Logo, uma troca de malha **pode** alterar a física sem edição direta de um parâmetro.

### Falta implementar/preparar e testar

- [ ] **INTEGRAÇÃO:** congelar massa, centro de massa, `BoxShape`, dimensões, offsets físicos e amortecimento/limites que afetam o movimento.
- [ ] **INTEGRAÇÃO:** verificar antes/depois se algum parâmetro funcional está sendo **recalculado** a partir da nova malha (inclusive AABB e raio das rodas); registrar resultado.
- [ ] **ESTÚDIO:** comparar bounds, origem e escala do novo visual com o envelope funcional do carro-base.
- [ ] **TESTE:** comparar inclinação longitudinal/lateral, rotação em saltos e recuperação pós-aterrissagem.
- [ ] **TESTE:** comparar colisão com barreiras, outros carros, obstáculos, danos e recuperação do veículo.

## 6. Motor, aceleração, freios e dirigibilidade

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** a física/dirigibilidade é configurada e atualizada por código e `CarDesc`; a geometria estática não contém esse comportamento.
- [x] **CONHECIMENTO:** estão documentadas rotinas de direção, torque, amortecimento e limites de rotação.
- [x] **CONHECIMENTO — PARCIAL:** detalhes de transmissão, controle auxiliar e diferenças entre todos os veículos não foram exaustivamente validados.

### Falta implementar/preparar e testar

- [ ] **INTEGRAÇÃO:** preservar cadastro-base, motor, torque, transmissão, steering, freios, ajustes de contato e controles, sem alterações por aparência.
- [ ] **TESTE:** aceleração, velocidade, deslocamento e velocidade máxima sob inputs e condições iguais.
- [ ] **TESTE:** desaceleração, distância de frenagem e reação ao freio.
- [ ] **TESTE:** esterçamento, raio de curva, trajetória e estabilidade em curvas.
- [ ] **TESTE:** aceleração + direção simultâneas, subidas/descidas e irregularidades relevantes.
- [ ] **PENDÊNCIA DE CONHECIMENTO:** fechar o inventário de todas as dependências funcionais do cadastro exato escolhido (incluindo valores inferidos e flags especiais).

## 7. Danos, armas, IA, upgrades e estados do jogo

### Conhecimento já adquirido

- [x] **CONHECIMENTO:** slots e posições de armamentos são definidos externamente à malha R3D.
- [x] **CONHECIMENTO:** há caminhos específicos para objetos/efeitos de dano e destruição; não são sinônimos do collider principal.
- [x] **CONHECIMENTO — PARCIAL:** preservação completa de IA, upgrades, armas e persistência **não foi validada** com um carro novo.

### Falta implementar/preparar e testar

- [ ] **INTEGRAÇÃO:** preservar slots, comportamento de armas, dano, upgrades, IA, progressão, regras e saves do cadastro original.
- [ ] **ESTÚDIO:** permitir pontos de montagem visuais explícitos e verificar folga de acessórios sem reprogramar disparos/danos.
- [ ] **TESTE:** armas e acessórios em movimento, colisão, efeitos, dano/destruição e upgrades relevantes.
- [ ] **TESTE:** comportamento dos adversários e do veículo-base controlado pela IA.
- [ ] **TESTE:** garagem, catálogo, perfil descartável, save, reabertura e retorno de corrida.
- [ ] **PENDÊNCIA DE ESCOPO:** veículos com esteiras, hover ou gravidade especial exigem perfil próprio; não extrapolar automaticamente as regras do Marauder.

## 8. Capacidades do Normandy Estúdio 3D

### O que já existe de fato (conforme a análise da própria dev/3d)

- [x] **ESTÚDIO EXISTENTE:** biblioteca de assets/referências com IDs, hash e organização por vistas.
- [x] **ESTÚDIO EXISTENTE:** contrato `Studio3DComponentDefinition` com ID, pai, `geometryNodeIds`, materiais, transform, quaternion, pivô, tipo/eixo de movimento e metadados opcionais de rig.
- [x] **ESTÚDIO EXISTENTE:** validações **dos dados do contrato** (IDs, ciclos, limites, vetores/quaternions).
- [x] **ESTÚDIO EXISTENTE:** inspeção de GLB (malhas, bounds, UV, normais, materiais e topologia), revisão manual e marcadores de qualidade.
- [x] **CONHECIMENTO:** TripoSR/TRELLIS instalados são single-image por inferência; preflight multivista **não** equivale à geração multivista integrada. Isso afeta fidelidade visual, não é pré-requisito para reaproveitar a física Motor Rock.

### O que falta à ferramenta universal

- [ ] **ESTÚDIO — PRIORIDADE 1:** vincular `geometryNodeIds` a nós/peças reais de um GLB e validar existência/identidade.
- [ ] **ESTÚDIO — PRIORIDADE 1:** permitir segmentação ou montagem de componentes reais (sem confundir contrato declarativo com geometria separada).
- [ ] **ESTÚDIO — PRIORIDADE 1:** editar e visualizar pivôs, origens, hierarquias, eixos e transformações por componente.
- [ ] **ESTÚDIO — PRIORIDADE 1:** preservar estruturas e transforms na importação/edição/exportação, com verificações antes/depois.
- [ ] **ESTÚDIO — PRIORIDADE 2:** validar escala, bounds e folgas contra contratos funcionais de destino fornecidos externamente.
- [ ] **ESTÚDIO — PRIORIDADE 2:** criar uma representação opcional e **neutra de motor** para interfaces de montagem (pontos, eixos, raios/limites de folga, sockets), sem implementar PhysX.
- [ ] **ESTÚDIO — PRIORIDADE 2:** exportar peças independentes com nomes/IDs e materiais consistentes; verificar perda de dados.
- [ ] **ESTÚDIO — PRIORIDADE 3:** oferecer visualização/ensaio de movimentos de articulações **quando houver geometria vinculada**, sem alegar equivalência de dinâmica real.
- [ ] **ESTÚDIO — OPCIONAL PARA ESTE OBJETIVO:** aprimorar geração multivista e fidelidade estética para os carros de conceito. É importante para aparência, mas **não substitui** os requisitos mecânicos acima.

**Não exigir do Estúdio universal:** simular ou substituir a física das rodas, suspensão, derrapagem e colisões do Motor Rock. Essas funções pertencem ao próprio jogo. A tarefa do Estúdio é fornecer **geometria compatível e metadados de montagem verificáveis**.

## 9. Adaptador Blender/R3D e validação no Motor Rock

### O que já foi demonstrado

- [x] **EXPERIMENTO LIMITADO:** Blender 5.3.0 importou/exportou um Marauder estático de um grupo material via OBJ/MTL.
- [x] **EXPERIMENTO LIMITADO:** R3D reaberto preservou faces e atributos restaurados por canto, com diferença de índice/vértices; **não** foi binariamente idêntico.
- [x] **EXPERIMENTO LIMITADO:** o veículo convertido apareceu na garagem de um runtime Motor Rock isolado.
- [x] **EXPERIMENTO PARCIAL:** comandos de aceleração, esterço e frenagem foram enviados/capturados em corridas de comparação; **não houve prova quantitativa de equivalência dinâmica**.

### O que falta para aceitar um carro novo

- [ ] **INTEGRAÇÃO:** fixar versão exata de executável, DLLs, dados, catálogo, `CarDesc`, rodas e arquivos carregados; não misturar versões de assets.
- [ ] **INTEGRAÇÃO:** definir como carroceria e rodas saem do Blender e entram nos respectivos recursos R3D, sem supor que um GLB hierárquico vira automaticamente um único R3D animado.
- [ ] **INTEGRAÇÃO:** validar conversão para todos os grupos de materiais, seams/UV/normais, eixos, escala, winding e formatos realmente usados no carro escolhido.
- [ ] **INTEGRAÇÃO:** preservar a montagem feita pelo Motor Rock (roda dianteira/traseira, offsets, espelhamento e pontos XYZ) na substituição visual.
- [ ] **INTEGRAÇÃO:** verificar equivalência dos parâmetros físicos antes/depois, inclusive fallbacks derivados de AABB/radius.
- [ ] **TESTE:** executar comparações original × convertido em runtimes e perfis isolados, **um processo por vez**, com controle/captura rastreáveis.
- [ ] **TESTE:** coletar evidências pareadas de aceleração/frenagem, esterço, rotação de roda, curso da suspensão, contato, derrapagem, saltos/aterrissagens e colisões.
- [ ] **TESTE:** verificar armas, dano, IA, upgrades e recuperação/saves no escopo do carro-base.
- [ ] **TESTE:** registrar diferenças, métricas, tolerâncias justificadas, versões, hashes, logs e capturas; reprovar se um campo funcional mudar sem autorização.
- [ ] **DISTRIBUIÇÃO:** confirmar direitos de uso/redistribuição dos assets originais; GPL do código não prova licença das malhas/texturas originais.

### Casos de teste mínimos (todos pendentes de equivalência completa)

| Cenário de teste pareado | Observar/medir | Situação |
|---|---|---|
| Reta e largada | Aceleração, velocidade, deslocamento e reação do motor | **Parcial**, sem comparação quantitativa |
| Esterço esquerda/direita | Ângulo e movimento visual das rodas, trajetória e raio de curva | **Parcial**, sem equivalência comprovada |
| Frenagem | Desaceleração e distância de parada | **Parcial**, sem equivalência comprovada |
| Piso irregular | Compressão/extensão por roda, folga visual e resposta da carroceria | **Pendente** |
| Curva com perda de aderência | Slip, drift, contato e recuperação | **Pendente** |
| Salto e aterrissagem | Contato das rodas, curso, estabilidade e recuperação | **Pendente** |
| Colisão com parede/outro carro | Reação, dano, contato e correção do estado do veículo | **Pendente** |
| Armas e upgrades | Slots, disparos, efeitos e comportamento funcional | **Pendente para equivalência completa** |
| IA e corrida completa | Trajetória, volta, progressão, perfil/saves e regras | **Pendente** |

## 10. Etapas de aprovação (gates)

### Gate A — Congelar o comportamento original (obrigatório antes de integrar)

- [ ] Escolher **um** cadastro-base exato (ex.: Marauder) e sua versão de runtime; registrar origem e hashes.
- [ ] Inventariar todos os arquivos/configurações funcionais, inclusive valores calculados por fallback.
- [ ] Registrar a configuração original de carroceria, rodas, física, slots, IA e demais sistemas relevantes.
- [ ] Declarar que novos assets não podem alterar esses dados sem aprovação expressa.

### Gate B — Modelo preparado pelo Estúdio 3D

- [ ] Corpo e peças separadas corretamente, com IDs, nós de geometria e origem/pivôs validados.
- [ ] Rodas nas posições e orientações previstas; escalas e offsets correspondentes ao contrato.
- [ ] Hierarquia, transforms, materiais e componentes preservados após exportação; nada é considerado funcional só por constar em metadata.
- [ ] Folgas verificadas no envelope e no curso de suspensão originais.

### Gate C — Exportação e integração sem alterar mecânica

- [ ] Exportador/adaptador validado para **todos os recursos concretos** do veículo-base.
- [ ] R3D/recursos reabertos e carregados em runtime isolado; corpo/rodas montados corretamente.
- [ ] Hashes/diffs demonstram que configurações físicas e de gameplay permanecem intactas; fallbacks auditados.

### Gate D — Equivalência funcional no jogo

- [ ] Testes pareados completos, documentados e repetíveis para todos os cenários da seção 9.
- [ ] Rodas, suspensão, contato, aderência, colisões e dirigibilidade equivalentes à baseline **dentro de tolerâncias definidas a partir de medições**.
- [ ] Sem alteração involuntária em danos, armas, IA, upgrades, progressão ou saves.
- [ ] Revisão final: **compatível com o comportamento original** somente após evidência suficiente; nunca afirmar "100% idêntico" só com documentação, renders ou preview na garagem.

## 11. Pendências prioritárias para a Normandy (ordem sugerida)

1. **Estúdio `dev/3d`:** transformar o contrato de componentes/pivôs em **montagem de peças reais** vinculada a nós GLB, editável, visualizável e exportável.
2. **Estúdio `dev/3d`:** adicionar verificações estruturais de transformações, eixos, folgas, montagem e round-trip; sem nova física de veículos.
3. **Projeto RIFFSHOT `feature/vehicles-3d`:** definir/adaptar o pipeline de exportação por peça e montar um carro **visual de teste** sobre um cadastro Motor Rock intacto.
4. **Projeto RIFFSHOT em runtime isolado:** congelar baseline e executar comparações mecânicas, começando por roda/esterço/suspensão, depois derrapagem, dirigibilidade, colisões e demais sistemas.
5. **Somente após gates aprovados:** produzir os carros autorais definitivos. A qualidade visual deve ter aceite próprio e separado do aceite mecânico.

## 12. Documentos de referência e limitações

**Fontes principais fornecidas:**

- `relatorio-consolidado.md` — *Engenharia veicular Motor Rock — referência para o Normandy Estúdio 3D*, sobretudo seções 1, 4, 5, 6 e 8.
- `Markdown colado.md` — checklist de comportamento mecânico fornecido nesta conversa, seções 1–9.
- `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles\docs\vehicle-engineering\motor-rock-architecture.md` — relações de `GameCar`, `CarWheel`, física e loader.
- `...\reusable-principles-and-tools.md` — princípios reutilizáveis, separação do visual e da física.
- `...\asset-inventory-and-blender-pipeline.md` — dados auxiliares, wheel points, `CarDesc`, modelos especiais.
- `...\visual-validation.md` — medições estáticas de R3D e rodas.
- `...\blender-validation-5.4.2.md` — conversão Blender 5.3.0 e preview isolado.
- `...\vehicle-functional-validation-5.4.3.md` — comparação de corrida parcial, sem validação quantitativa completa.

**Limites de evidência:** este checklist foi produzido por análise da documentação e do relato consolidado da Normandy; **não** executou Blender, Motor Rock ou testes próprios nesta revisão. Os itens com `[x]` referem-se a conhecimentos documentados ou capacidades descritas no relatório, não certificação universal. As fases ainda precisam de confirmação no código/runtime exatos antes de receber um status de implementação ou aprovação.
