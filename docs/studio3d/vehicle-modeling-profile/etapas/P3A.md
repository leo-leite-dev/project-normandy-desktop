# P3A — Contrato de integração de saída visual para Motor Rock

**Estado:** proposta técnica documentada; implementação não iniciada
**P3:** permanece **pendente**
**Fonte de conhecimento:** análise de código Motor Rock e experimentos registrados em documentação local
**Limite desta etapa:** não executar conversor, não alterar recursos de jogo e não tocar outra worktree

## Objetivo e separação de responsabilidades

Definir a fronteira entre o Estúdio 3D universal e um futuro adaptador específico de Motor Rock. A saída da modeladora deve ser geometry/components visualmente identificáveis; somente o adaptador interpreta o cadastro/recursos de um veículo Motor Rock concreto.

```text
GLB Asset P2 + extras Normandy + P1 profile (read-only)
        │ Asset ID/SHA e contrato validado
        ▼
Adaptador Motor Rock versionado (futuro, fora do núcleo universal)
        │ recursos R3D/materiais visuais + manifest de proveniência
        ▼
Cópia de runtime de teste isolada; arquivos físicos/de gameplay preservados
```

O P2 persiste o GLB como Asset pessoal content-addressed e versão da biblioteca. O botão **Usar no projeto** pode materializar uma cópia como Asset do Projeto; isso não exporta R3D nem concede ao modelador acesso a uma instalação do Motor Rock. O adaptador futuro deve obter o GLB exato por uma API/Asset scope validado e escrever apenas em staging isolado autorizado.

## Contrato de entrada para o adaptador

O pacote de entrada é o GLB P2 selecionado, identificado por Asset ID/SHA-256, junto com o `extras` P2 v1 e o vínculo P1. O GLB contém geometria transformada na hierarquia GLTF e metadados versionados para IDs de componente, `geometryNodeIds`, transform, `geometryOrigin`, pivô, eixo/tipo de movimento e `materialIds`.

O perfil mecânico P1 salva somente profile ID/nome/versão/hash e o mapa componente-roda → mount ID. **Os valores do perfil externo não ficam armazenados**: o adaptador deve solicitar novamente o JSON P1 e conferir o SHA-256 com o vínculo antes de converter. O perfil deve declarar coordenadas e unidades; converter para o frame R3D é trabalho do adaptador, não inferência do GLB ou da UI.

### Manifest de saída proposto

O adaptador gera um manifest versionado, separado dos dados físicos do jogo, contendo ao menos:

- versão/schema do manifest e do adaptador;
- identificador e versão exatos do runtime Motor Rock de teste, catálogo e cadastro de veículo escolhidos;
- Asset ID do GLB P2, schema P2 e SHA-256 do perfil P1 validado;
- convenção e matriz explícita GLB-local → destino: unidades, handedness, eixos, winding e normalização;
- para cada componente, `componentId`, tipo, nós fonte, papel visual e chave do recurso visual concreto que o loader do veículo consome;
- para carroceria e cada mesh visual de roda, arquivo R3D produzido, bounds e SHA-256;
- para cada material/subset, `materialId`/`mathId`, material/texture resource do destino, UV/atlas e hashes;
- perdas, conversões, valores não mapeados e validações executadas;
- inventário pré/pós e hashes dos arquivos funcionais do veículo-base.

Os nomes/caminhos concretos de R3D, material e textura são definidos a partir do cadastro e do loader do veículo selecionado. Não usar nomes genéricos nem inferir destino de um `componentType`.

## Mapeamento do contrato observado

### R3D e hierarquia

A inspeção existente de `R3DFile.cpp`/`R3DFile.h` registra R3D como malha estática: versão, flag `leftCoordSys`, UV0 opcional, posições/normais, faces de índices 32-bit e grupos `{mathId, sFace, faceCnt}`. O reader não demonstra bones, skin weights, morph targets, pivôs nomeados, sockets, animação, LOD ou implementação de export em `SaveToStream`.

Logo, o adaptador deve achatar transforms **só na malha R3D de cada recurso visual**, após validar o contrato de transforms. O manifest guarda a relação com o `componentId`, nó GLB e arquivo R3D; a hierarquia/pivô não é declarada como preservada dentro do R3D. No jogo, a articulação das rodas visuais é montada/sincronizada pelo código do Motor Rock.

### Carroceria e física

A análise de `DataBase::LoadCars`/`LoadCar` documenta `CarDesc` separando mesh/transform de apresentação (`bodyMesh`, possível `bodyMesh2`, `bodyOffsetModel`, `bodyScaleModel`) da física do corpo (`bodyAABB`, `bodyScale`, `bodyOffset`, massa e `centerMassPos`). No caminho examinado, o collider usa `BoxShape`/AABB, não a malha R3D como collider triangular.

**Gate crítico:** substituir o visual sem alterar `bodyAABB`, escala/offset físicos, massa ou centro de massa. Se o loader derivar `bodyAABB` do AABB visual porque não há valor explícito, mudar o R3D pode mudar a colisão mesmo sem editar o arquivo físico. O P3 deve bloquear esse veículo, salvo se provar que o valor físico efetivo permanece idêntico dentro de tolerância autorizada; não adicionar tuning para compensar.

### Rodas, pivôs e curso

O estudo `GameCar.cpp` registra `CarWheels::LoadPosTo`, `CarWheel`, `WheelShape` e `PxSyncWheel`: a posição mecânica XYZ é externa à malha, a roda visual é filho gráfico, e pose/curso/direção/rolagem são atualizados pelo jogo. No loader examinado, índices 0 e 1 são direcionáveis/front; raio pode vir de `wheelRadius` ou de fallback pelo AABB visual; offsets visuais não são o ponto de contato físico.

O adaptador deve:

1. usar os pontos de montagem, eixos, raio/curso e perfil P1 do veículo exato;
2. associar os IDs de roda P1 às **chaves de recursos visuais realmente carregadas** pelo `CarDesc`/loader;
3. manter a ordem XYZ dos arquivos do jogo quando ela tiver semântica, sem ordenar por nome ou centro;
4. exportar cada recurso visual de roda/body separadamente quando o destino assim exigir, sem incorporar rodas duplicadas ao mesh da carroceria;
5. manter pontos XYZ, radius, offsets, `WheelShape`, suspensão e sincronização do jogo inalterados;
6. recusar associações ausentes, ambíguas, fora de tolerância ou com unidade/eixo não provados.

Os números publicados para o Marauder no estudo são exemplos medidos específicos, alguns sem calibração de unidade. Eles não são defaults nem um perfil universal.

### Materiais e imagens

O `mathId` de R3D é grupo/subset, não um material PBR. A associação real vem de material libraries/configuração e texturas externas (o estudo descreve DDS e UV0 no Marauder). O adaptador precisa de uma tabela explícita de GLB material/subset → material/`mathId`/texture resource. BaseColor, metalness, roughness, normal, alpha, UV transforms e formatos que o destino não aceita devem constar no relatório de perdas; recusar mapeamento ambíguo, múltiplos grupos ou atlas sem destino comprovado.

O round-trip P2 validado em Tauri usou materiais PBR simples **sem textura**; não prova conversão GLB PBR → material library/DDS do jogo.

## Caminho mínimo e seguro para um veículo visual

1. **Fixar alvo:** escolher um único ID/cadastro de veículo, versão de executável/DLL/data e caminhos efetivamente usados na garagem e corrida. Obter autorização/licença dos assets de origem e saída.
2. **Criar baseline isolada:** copiar os arquivos necessários para uma cópia de teste; registrar hashes de executável/runtime, `CarDesc`, arquivos de posições/raios de roda, R3D, material libraries e texturas. Identificar de onde cada valor efetivo é carregado ou inferido.
3. **Selecionar a versão P2 exata:** usar o Asset ID/SHA do GLB round-trip, confirmar versão/schema P2 e integridade do blob. Não usar um preview, imagem ou GLB de versão diferente.
4. **Revalidar P1:** reabrir o JSON mecânico externo; conferir que seu hash coincide com o vínculo salvo. Conferir cada roda → mount, centro/pivô/eixo, bounds, escala, curso e alertas; o adaptador recebe o perfil validado, nunca tuning novo.
5. **Pré-voo do veículo:** provar que `bodyAABB` e `wheelRadius` são explícitos ou comparar seus valores efetivos antes/depois. Se trocar mesh altera algum fallback de colisão/raio, bloquear em vez de tocar parâmetros físicos.
6. **Converter em staging:** produzir R3D/material resources para as chaves visuais exatas, aplicar transform GLB→R3D explícito e escrever manifest/relatório. Nunca sobrescrever Assets ou arquivos do jogo-base.
7. **Verificar artefatos:** abrir cada R3D com o reader/loader correto; comparar partes, vértices/faces, bounds, normas, winding, UV, grupos/`mathId`, materiais, nomes e hashes. Round-trip não precisa ser byte-idêntico, mas diferenças geométricas/material devem estar quantificadas e aprovadas.
8. **Provar não mutação:** diff/hash deve mostrar que `CarDesc`, wheel points/radius, física, slots, gameplay e demais arquivos não foram alterados. Saída autorizada deve conter somente os recursos visuais mapeados e o manifest.
9. **Teste visual mínimo:** iniciar uma cópia do runtime isolada, um processo por vez, carregar o veículo na garagem e capturar body/rodas/materiais. Garage preview prova carregamento/renderização naquele cenário, não corrida nem equivalência dinâmica.

Qualquer gravação futura deve mirar somente a cópia de runtime explicitamente selecionada. Aplicar à instalação principal, distribuir arquivos ou mudar um catálogo de veículo exige autorização separada; esta proposta não instala nem exporta arquivos.

## Gates de validação para a futura implementação P3

P3 só pode ser considerada validada quando evidências repetíveis demonstrarem:

- fixture de round-trip R3D/GLB com contagens, bounds, faces, normais, UV, grupos e materiais comparados por valores/hashes;
- todos os recursos do veículo-base exato identificados e carregados pelo runtime escolhido;
- carroceria e rodas visuais vinculadas ao recurso certo, sem roda ausente/duplicada e sem transforms duplos;
- centres/pivôs/orientações visuais coerentes com os mounts P1, após conversão de coordenadas explicitamente medida;
- SHA/diff zero para arquivos de física/gameplay e análise dos valores derivados por AABB/radius;
- alerta/recusa para extensão, material, grupo, geometria ou propriedade não preservada;
- Tauri exporta apenas o GLB/Asset de origem selecionado e o adaptador escreve apenas no staging autorizado;
- captura da garagem em runtime isolado com versão, hashes e limites registrados.

Isso não valida direção, rotação animada, curso em movimento, suspensão, colisões, danos, armas, IA, saves, corrida ou gameplay. Esses requisitos permanecem gates posteriores; não deduzir equivalência por um preview visual.

## Evidências e proveniência

Esta proposta foi elaborada a partir dos estudos locais que já sintetizam leitura somente leitura do código Motor Rock. Nenhum código ou arquivo de outra worktree foi alterado ou executado nesta etapa documental.

- [`relatorio-consolidado.md`](../../../motor-rock-vehicle-engineering/relatorio-consolidado.md), principalmente arquitetura, R3D, round-trip e limites P2.
- [`checklist_mecanico_motor_rock_normandy.md`](../../../../references/motor-rock/checklist_mecanico_motor_rock_normandy.md), gates A–D, rodas, perfil P1 e validação em runtime.
- [`normandy-studio3d-vehicle-assembly-principles.md`](../../../../references/normandy-studio3d-vehicle-assembly-principles.md), separação de visual/física e limites universais.
- Fontes Motor Rock citadas pelos estudos para verificação futura no checkout/runtime exato: `src/Rock3dGame/source/game/DataBase.cpp`, `src/Rock3dGame/source/game/GameCar.cpp`, `src/Rock3dEngine/source/res/R3DFile.cpp`/`header/res/R3DFile.h` e `src/Rock3dGame/source/game/Race.cpp`.

**P3A registra apenas este contrato/proposta. P3 permanece pendente.** Não foi implementado adaptador, conversor R3D, integração ao jogo, export para worktree/instalação nem teste de corrida.
