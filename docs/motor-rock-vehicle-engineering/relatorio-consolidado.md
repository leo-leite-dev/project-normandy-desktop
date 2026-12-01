# Engenharia veicular Motor Rock — referência para o Normandy Estúdio 3D

**Finalidade:** reunir evidências e princípios reutilizáveis para aprimorar a modeladora 3D universal e orientar a criação de um veículo visualmente novo sem alterar a mecânica original do Motor Rock.

**Escopo desta referência:** análise documental e de experimentos já registrados nas duas análises do Motor Rock. Este texto não implementa conversor, integração, física, rig ou funcionalidade no Estúdio 3D; também não declara que os testes pendentes foram realizados.

## Como ler as evidências

- **Comprovado no código/documentação:** contrato visível nos fontes consultados; não implica validação dinâmica.
- **Demonstrado no experimento:** resultado observado no teste descrito, limitado às condições e arquivos daquele teste.
- **Hipótese cautelosa:** interpretação compatível com evidências parciais, mas ainda não provada em todos os assets/versões.
- **Pendente/não validado:** exige inspeção adicional, validação em runtime ou decisão do proprietário.

## 1. Arquitetura de um veículo no Motor Rock

### Carroceria, catálogo e física

**Comprovado no código:** `DataBase::LoadCars`/`LoadCar` constrói o veículo a partir do cadastro `CarDesc` e dos arquivos auxiliares. A carroceria visual entra como nó de mesh em `graph::Actor`, associada a uma biblioteca de materiais; podem existir `bodyMesh2` e material `Car\blend`. Transformações de apresentação como `bodyOffsetModel` e `bodyScaleModel` pertencem ao nó visual.

O corpo físico é separado: `RockCar`/`px::Actor` usa `NxBody` e, no caminho de carro convencional examinado, um `BoxShape` descrito por `bodyAABB` ou estimado a partir do AABB visual. Ao collider são aplicados `bodyScale` e `bodyOffset` próprios. `centerMassPos` também é um parâmetro à parte. A aparência da carroceria, seus transforms visuais, a caixa de colisão e o centro de massa não são uma única transformação.

**Consequência para modelagem:** para preservar comportamento, substituir ou editar o visual não autoriza regenerar collider, mover pontos de roda, mudar massa/centro de massa ou recalibrar tuning. A geometria deve caber e se alinhar ao contrato funcional aprovado.

### Rodas, direção e suspensão

**Comprovado no código/documentação:** `CarWheels::LoadPosTo` lê triplas XYZ em uma sequência ordenada. `LoadCar` cria um `CarWheel` para cada posição. Cada roda tem `WheelShape` próprio e um ator gráfico filho; mesh visual, ponto de contato e estado de simulação são entidades distintas.

- A ordem do arquivo tem semântica neste loader: os índices `0` e `1` são marcados como rodas direcionáveis/front; os seguintes são classificados como traseiros. O sinal `lead` também depende de índice e dos flags da driveline.
- O raio vem de `wheelRadius` quando fornecido; se zero, o loader infere metade da extensão X do AABB do mesh visual. Zero é fallback, não um raio nulo.
- `wheelOffsetModel` e `_offset` podem ajustar a posição/apresentação visual sem deslocar o ponto de contato físico.
- Para `pos.y < 0`, há espelhamento visual com escala Y invertida e alteração de culling. Não generalizar esse procedimento sem verificar handedness e convenção do destino.
- `NxWheelShapeDesc` configura raio, massa inversa, curso da suspensão, mola, amortecedor, friction e pose. Valores vêm do `CarDesc` e variam por veículo.
- `CarWheel::PxSyncWheel` combina pose local da shape e deslocamento de suspensão, e aplica rotações visuais de esterço/rolagem. O pivô/centro visual não deve ser confundido com o ponto físico de contato.
- O descritor inclui uma rotação fixa composta por 90° em X e Z no caminho examinado; é um detalhe legado que deve ser reproduzido somente no adaptador Motor Rock após validação.
- Callbacks de contato atualizam slip/reação/limites de carga e os efeitos de condução usam esses estados. São regras de gameplay, não propriedades inferíveis do mesh.

**Exemplo Marauder — específico do veículo, não reutilizar como padrão universal:** quatro pontos documentados como `(0.919, ±0.754, -0.250)` e `(-0.800, ±0.754, -0.250)`, entre-eixos aproximado `1.719`, bitola dianteira `1.508`, raio configurado `0.42947042`, massa `2000` e curso/mola/amortecedor `0.30 / 140000 / 1000`. As coordenadas são da origem observada; unidade métrica não foi calibrada. `marauderWheel.txt` é o arquivo chamado pelo perfil de corrida; `marauder.txt` contém os mesmos XY e outro Z, sem uso comprovado naquele caminho.

### Hierarquia, pivôs e acessórios móveis

**Comprovado no código:** rodas são objetos gráficos filhos do carro e sincronizam com shapes de física; a hierarquia de objetos é montada pelo código. Não foi encontrado rig de ossos no importador R3D examinado.

**Hipótese geométrica limitada ao Marauder medido:** o centro do AABB do mesh da roda fica próximo de `(0,0,0)`, coerente com rotação visual em torno da origem local; o R3D não declara um pivô. A carroceria tem AABB local deslocado, com centro aproximado `(0.2525, 0.0272, 0.1564)`. Logo, não recentrar todo mesh nem tratar origem local, offset visual e pivô como sinônimos.

Armas/acessórios da garagem usam registros `PlaceSlot`/`PlaceItem`, posição, rotação e offset, e são anexados como instâncias ao veículo. Não são bones nem sockets dentro do R3D. Adicionar um acessório pode exigir configuração autorizada da garagem/código além do mesh.

**Princípios reutilizáveis no Estúdio 3D:** modelar peças móveis como componentes com identidade, pai, transform local, pivô, eixo de movimento e ponto de montagem explícitos. Uma definição estrutural de dobradiça/rotação/translação não cria animação, rig ou simulação. Preservar ordem de itens quando o formato de origem a declarar semântica; não inferir que todo veículo usa a regra de índices do Marauder.

## 2. Separação de responsabilidades

| Domínio | Motor Rock observado | Regra recomendada para a modeladora universal |
| --- | --- | --- |
| Geometria visual | Mesh R3D estático aplicado a nó gráfico; pode coexistir com outro mesh e material. | Manter malha, materiais, hierarquia e transforms de render independentes dos dados de gameplay. |
| Componentes móveis | Rodas têm mesh/ator visual e `WheelShape`; sincronização é feita pelo código. | Dar IDs, pivôs, eixos e transforms próprios a peças móveis; não presumir que a geometria tenha sido criada separadamente só porque existe um contrato. |
| Colisor da carroceria | `BoxShape` com `bodyAABB` e transforms físicos independentes; não foi observado collider triangular no caminho `LoadCar`. | Não gerar/alterar collider automaticamente a partir do mesh sem contrato e autorização específicos. |
| Física | `NxBody`, `NxWheelShape`, COM, massa, direção, suspensão, aderência e callbacks configurados por código/dados de veículo. | Tratar parâmetros físicos como dados do destino, fora do asset visual; não copiar tuning entre modelos. |
| Animação/rig | Não observado no R3D nem no caminho de carro analisado; roda é articulada/sincronizada por código. | Separar hierarquia, metadados de movimento, rig e animação executável; declarar claramente o nível existente. |
| Acessórios/slots | `PlaceSlot`/`PlaceItem` e instâncias externas à malha. | Representar attachments/sockets explicitamente, sem semântica específica de armas ou dependência de faces. |

## 3. R3D, materiais e formatos

### O que o leitor R3D comprova

O parser examinado em `src/Rock3dEngine/source/res/R3DFile.cpp` lê um registro binário estático com `version`, `leftCoordSys`, flag de UV, vértices com posição/normal/UV0 opcional, faces com índices 32-bit e grupos `{mathId, sFace, faceCnt}`. `mathId` é identificação de grupo/subset usada para associar material; não é um nome PBR embutido. A engine associa bibliotecas de materiais e texturas por configurações/código.

O loader não demonstra suporte a bones, skin weights, morph targets, pivôs nomeados, sockets, LOD ou animação. `SaveToStream` não implementa exportação. O R3D do Motor Rock é, portanto, um formato estático específico e não um formato interno apropriado para o Estúdio 3D universal.

**Pendências de formato:** a leitura binária depende dos tipos/layout da plataforma examinada; o parser lê `version` e `leftCoordSys`, mas não os interpreta no caminho observado. Endian, convenção de bool, handedness, winding, unidade, política completa de IDs e compatibilidade histórica precisam ser provados com assets e loader de cada versão.

### Materiais e recursos

**Comprovado:** no Marauder analisado, o R3D tem um grupo `mathId=1`; o loader aplica biblioteca/material e DDS de fora da malha. A extração local registrou carroceria e roda compartilhando o DDS DXT3 de 1024×1024; Crush usa DDS DXT1 de 512×512. UV0 ocupa regiões diferentes do atlas entre corpo, roda e Crush.

**Pendente:** a extração de assets não tinha licença específica encontrada; a licença do código não comprova direito de redistribuir assets. Foi documentada divergência `.tga`/`.dds` entre fontes/configurações e o caminho exercitado no preview não valida todos os fluxos do jogo.

## 4. Blender e pipeline de exportação

### Experimento documentado Blender ↔ OBJ/MTL ↔ R3D

O relatório `blender-validation-5.4.2.md` registra um round-trip headless com **Blender 5.3.0** — o nome 5.4.2 identifica a etapa/cópia de runtime, não a versão efetivamente reportada pelo Blender. O experimento foi limitado a uma carroceria Marauder, malha estática e um grupo `mathId=1`:

1. R3D de uma cópia baseline foi convertido a OBJ/MTL; DDS foi copiado para uma pasta temporária.
2. Blender importou/exportou em background com eixos/escala definidos e transform aplicado.
3. Um round-trip de controle e uma alteração de `+0.01` no X local de um vértice de maior X foram comparados.
4. Posições por canto foram preservadas com erro máximo `6.18e-7`; UV e normais originais foram restauradas por canto, pois normais OBJ brutas divergiram até `0.01137`.
5. R3D reaberto teve 6.701 vértices contra 6.652 de origem, mantendo as 4.566 faces e grupo. Round-trip não foi byte a byte idêntico.
6. A cópia R3D editada foi aberta na garagem de um runtime Motor Rock 1.2.0 isolado, demonstrando carregamento/renderização naquele cenário.

**O que isso demonstra:** um adaptador e verificador podem preservar superfície/atributos sob um contrato estreito se compararem faces e cantos, tratarem seams e recusarem mapeamento ambíguo.

**O que não demonstra:** exporter Blender/R3D universal, multi-material, múltiplos `mathId`, seams arbitrários, preservação de hierarquia/pivôs/rig, gameplay ou física. O laboratório em `references/motor-rock/blender-r3d-roundtrip-lab.py` também é explícito como utilitário temporário e específico: uma malha/um grupo contíguo, edição de um vértice, temporários e saída restrita a uma cópia `marauder.r3d`. O helper `r3d-obj-roundtrip-lab.py` por ele referenciado não está presente na pasta local `references/motor-rock/`; o script não foi executado nesta tarefa.

### Pipeline seguro recomendado

- Manter `.blend` como fonte editável e derivados em diretório separado; nunca sobrescrever baseline.
- Importar/exportar por adaptador versionado, com eixos, escala, grupos, materiais e política de normais/UV explícitos.
- Executar controle sem edição antes de aceitar round-trip editado; comparar posições por canto, normais/UV, grupos, contagem de faces, bounds e hashes da origem.
- Rejeitar mudanças topológicas ou merges de seams quando não houver mapeamento seguro dos atributos.
- Validar pelo leitor e pelo loader real do destino em cópia runtime isolada. Abrir no viewer confirma carregamento/renderização, não condução.

## 5. Evidências de validação e níveis de confiança

| Evidência | Estado | Limite da conclusão |
| --- | --- | --- |
| `R3DFile.cpp` e `DataBase.cpp` lidos estaticamente | **Comprovado no código** | A presença de um campo ou caminho não prova seu uso em todos os veículos/versões. |
| Métricas R3D e DDS do Marauder lidas/medidas em extração local; índices finitos, bounds, UV e grupos reportados | **Demonstrado por leitor estático** | Não equivale a validação do loader/runtime; assets e licenças permanecem locais. |
| Round-trip de controle, edição de vértice e reabertura R3D pelo leitor | **Demonstrado experimentalmente** | Um mesh estático/um grupo; sem byte-identidade e com duplicação de vértices. |
| Marauder convertido visível em garagem isolada | **Demonstrado visualmente** | Runtime Motor Rock 1.2.0 copiado, cenário de garagem; não valida corrida ou física. |
| Comparação original/convertido em corrida | **Parcial** | Houve sequência parcial e tentativas bloqueadas por foreground/processos concorrentes; sem corrida completa ou medidas de suspensão/dirigibilidade. |
| Modelagem Axel Etapa 5.5 com 335 objetos e sete renders, rejeitada por baixa fidelidade visual | **Resultado de produto informado pelo proprietário** | Número de objetos e renders não representa aprovação visual; não houve integração R3D ou validação em gameplay. |
| X como comprimento, Y como largura e Z como altura nos assets medidos; roda centrada próximo da origem local | **Hipótese sustentada pelos exemplos** | Não prova handedness ou unidade global; R3D não declara pivô nomeado. |
| Exportação Blender→R3D geral, vários grupos, pivôs/sockets no formato, física equivalente | **Pendente** | Exige especificação, casos de teste, exporter compatível/licenciado e validação no runtime exato. |

## 6. Estúdio 3D da Normandy: capacidades e lacunas

### Já existe

- Biblioteca de Assets pessoais com Asset ID/SHA-256, referências ordenadas por perspectiva/finalidade/prioridade e estado de validação.
- Preflight multivista com registro de referências recebidas/selecionadas/previstas; o runtime instalado de TripoSR e TRELLIS segue single-image, portanto referências adicionais não são combinadas pela inferência atual.
- Contrato tipado `Studio3DComponentDefinition`: IDs, tipo, pai, `geometryNodeIds`, materiais, posição, quaternion, pivô, tipo/eixo de movimento e metadados opcionais de rigging. O validador verifica IDs, limites, ciclos, quaternion quase unitário, eixos e metadados.
- Inspeção GLB de malhas, bounds, UV, normais, materiais/texturas e indicadores topológicos; revisão visual/manual por versão, comparações, estados de qualidade e observações.
- Condição manual para marcar “pronto para rig futuro”, incluindo inspeção topológica completa e ausência de bordas abertas, não-manifold e triângulos degenerados. Isso não declara prontidão para animação.

### Contratos sem comportamento implementado e lacunas prioritárias

- O schema de componentes descreve uma estrutura futura; não gera peças, não segmenta automaticamente o GLB, não liga IDs a nós verificados, não monta hierarquia executável e não aplica pivôs/movimentos no viewer.
- Não há pipeline genérico de roda/suspensão/direção, colliders ou física de veículo. Essa separação deve permanecer explícita e configurável por destino, sem incorporar PhysX/Motor Rock à modeladora universal.
- Revisão manual e inspeção topológica não garantem fidelidade à referência. A rejeição do Axel 5.5 mostra a necessidade de gates visuais por vista e de feedback/revisão antes de uma etapa de rig/export.
- O fluxo integrado de geração multivista não está disponível no runtime documentado; o Visual Hull validado em 2B produziu envelope grosso sem peças separadas e a Fase 2 permanece aberta.
- Há experimentos de edição/revisão e Blender fora do fluxo de edição universal, mas não um conversor universal com round-trip comprovado para hierarquia, pivôs, grupos e componentes móveis.
- “Pronto para rig futuro” e ausência de defeitos topológicos são critérios conservadores; aplicações com shells sobrepostos/peças independentes podem precisar de validação por componente e por finalidade, em vez de um único score global.

## 7. Requisitos desde o início da modelagem

1. **Fixar alvo e escopo:** escolher cadastro/versão exatos do Motor Rock e definir se a entrega é apenas visual. Confirmar referências, autorização e licença dos novos assets.
2. **Inventariar baseline sem mutação:** hashear R3D, DDS, TXT, XML e fontes relevantes; identificar quais arquivos são realmente carregados pelo modo escolhido.
3. **Medir a montagem existente:** registrar wheel points e ordem, raio, eixo/centro visual, offsets, transforms do body, `bodyAABB`, escalas/offsets físicos, massa/COM, slots e meshes adicionais. Não deduzir valores por imagem.
4. **Confirmar coordenadas no viewer/runtime:** validar origem, unidade, frente, handedness, eixo para cima, winding e transforms antes de modelar. Os exemplos observados sugerem X longitudinal/Y largura/Z altura, sem provar convenção global.
5. **Definir envelopes e pivôs:** preservar bounds funcionais e áreas de curso das rodas; definir pivôs de rodas e attachments como pontos explicitamente medidos no espaço local. Diferenciar origem do mesh, pivô visual e ponto físico.
6. **Separar componentes editáveis:** carroceria, cada roda visual, aerodinâmica, motor/detalhes e acessórios que precisem de transform próprio; definir IDs estáveis, nomes, pais, transforms e materiais/subsets desde o arquivo-fonte.
7. **Modelar o visual ao redor da física aprovada:** não mover rodas/collider/COM nem alterar suspensão/direção para esconder clipping. Se a forma requerida exceder o envelope, registrar o conflito para decisão, sem correção automática do tuning.
8. **Planejar UV/material e formato de saída:** mapear material/subset para o renderer real; não supor que `mathId` seja um material PBR ou que o Blender carregue diretamente as bibliotecas da engine.
9. **Criar gates de fidelidade visual:** usar ortogonais coerentes para silhueta/proporção e perspectivas/detalhes para acabamento; revisar frente, traseira, lados e topo. Um set completo de renders, muitos objetos ou topologia limpa não substituem o aceite do proprietário.

## 8. Checklist técnico — novo veículo visual, comportamento original

### Obrigatório antes/durante a modelagem

- [ ] Confirmar por escrito o veículo/cadastro-base e que o escopo preserva sua mecânica.
- [ ] Usar cópia autorizada e isolada dos assets e registrar hashes/origem; não sobrescrever baseline nem arquivos da instalação/main.
- [ ] Conferir arquivos efetivamente lidos por cada caminho (garagem/corrida), evitando misturar TXT de coordenadas ou versões de catálogo.
- [ ] Registrar wheel points na ordem original, raio, offsets, meshes front/back, body transforms, `bodyAABB`, COM, massa, suspensão, driveline, direção, slots e materiais.
- [ ] Validar frame de coordenadas e escala no runtime antes de fixar a cena Blender.
- [ ] Guardar fonte `.blend` com nomes/IDs e componentes claros; definir origem e pivôs locais para rodas/acessórios independentes.
- [ ] Manter geometria visual e collider/física em contratos separados; não alterar `CarDesc`, TXT de rodas, XML, slots ou tuning por iniciativa do modelo visual.
- [ ] Conferir que rodas giram/esterçam em torno dos pivôs visuais previstos e permanecem alinhadas ao ponto físico e ao curso aprovado.
- [ ] Registrar decisões quando as referências forem inconsistentes e obter revisão visual antes de avançar.

### Obrigatório para conversão e validação

- [ ] Confirmar que importer/exporter é compatível com a versão R3D e licenciado; Blender OBJ/FBX intermediário não é R3D.
- [ ] Usar conversão temporária e controle sem edição; validar contagens, índices, bounds, grupos, UV/normais por canto, orientação, escala e hashes.
- [ ] Reabrir a saída com leitor e loader/runtime corretos; manter cópia e backup sob a worktree de teste autorizada.
- [ ] Conferir garagem/preview quanto a material, culling, escala, alinhamento de rodas, clipping e acessórios.
- [ ] Comparar baseline/convertido em perfil descartável, runtime idêntico e condições pareadas; nunca usar saves reais.
- [ ] Controlar somente o HWND/PID do processo de teste, um runtime de cada vez; suspender se houver outro processo concorrente.
- [ ] Registrar separadamente evidência visual, estrutural e funcional. Não declarar dinâmica validada com base apenas em imagens de garagem.

### Pendências que bloqueiam uma alegação de compatibilidade completa

- [ ] Confirmar unidade/handedness/winding e comportamento de todos os campos da versão R3D de destino.
- [ ] Validar multi-grupo/material, seams, transforms não triviais e todos os nós móveis no conversor real.
- [ ] Executar corrida comparativa completa e segura; medir direção, aceleração/frenagem, curso de suspensão, contato, aterrissagem, colisão e acessórios quando relevantes.
- [ ] Revisar licença e direito de uso/distribuição de meshes, texturas, referências e ferramentas.
- [ ] Obter aceite visual explícito do proprietário para o modelo e cada discrepância resolvida.

## 9. Referências e proveniência

### Documentos Motor Rock consultados em modo somente leitura

Raiz local: `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles\docs\vehicle-engineering\`

- `motor-rock-architecture.md` — fluxo `LoadCars`/`LoadCar`, rodas, pivôs, transformações, física, materiais, slots e formato R3D.
- `reusable-principles-and-tools.md` — separação entre conceitos específicos e princípios reutilizáveis, isolamento e pipeline proposto.
- `asset-inventory-and-blender-pipeline.md` — arquivos observados, coordenadas Marauder, limites R3D, materiais e pipeline Blender→conversor→runtime.
- `visual-validation.md` — leitor estático, métricas, projeções, DDS/UV e limitações da inspeção.
- `blender-validation-5.4.2.md` — experimento Blender/OBJ/R3D e preview em runtime copiado.
- `axel-ryder-modeling-5.5.md` — escopo, arquivo `.blend`, 335 meshes, sete renders e dimensões do experimento de modelagem; a baixa fidelidade visual foi rejeitada pelo proprietário.
- `vehicle-functional-validation-5.4.3.md` — evidências e interrupções da comparação original/convertido por janela.

### Fontes de código e experimentos citados pelos documentos

- `src/Rock3dGame/source/game/DataBase.cpp` — `LoadCar`, criação de corpo/rodas e parâmetros `CarDesc`; trechos indicados no relatório de arquitetura, especialmente linhas 328–428, 534–591 e perfis de `LoadCars`.
- `src/Rock3dGame/source/game/GameCar.cpp` — `CarWheels`, `CarWheel::PxSyncWheel`, steering/roll visual, suspensão e contatos; especialmente linhas 71–97, 177–263 e 370–428.
- `src/Rock3dGame/source/res/R3DFile.cpp` e `src/Rock3dEngine/header/res/R3DFile.h` — parser e limites do formato estático.
- `src/Rock3dGame/source/game/Race.cpp`, `RaceMenu2.cpp` e `Player.cpp` — dados de slots e montagem de acessórios.
- `references/motor-rock/blender-r3d-roundtrip-lab.py` nesta worktree — referência experimental localizada; helper referido ausente nesta pasta e não executado nesta consolidação.
- `references/normandy-studio3d-vehicle-assembly-principles.md` — princípios reutilizáveis previamente registrados na Normandy; este relatório consolida e contextualiza o material para revisão externa.

As referências a linhas são pistas de navegação baseadas nos documentos analisados; confirmar no checkout/versão exatos antes de usar para uma implementação. As fontes externas não foram alteradas. Nenhum runtime, conversor, modelo, física ou teste foi executado nesta tarefa.
