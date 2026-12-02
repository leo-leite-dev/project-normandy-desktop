# P3B — Adaptador experimental GLB → R3D

**Referência:** P3A (`bd27378`, contrato proposto de integração visual)
**Estado:** **conversão experimental validada pelo parser C++ original em harness isolado; integração Motor Rock não validada**
**P3:** permanece **pendente**
**Escopo:** fixture sintético, adaptador separado do núcleo universal e staging dentro deste repositório

## Resultado

Foi implementado um adaptador experimental em JavaScript/Three.js para o fixture controlado previamente criado. Ele gera cinco arquivos estáticos R3D: carroceria e quatro recursos visuais de roda. O formato binário foi confirmado pela leitura do `R3DFile.cpp` original, invocado sem alterações em um harness C++ isolado.

O round-trip estrutural pelo parser original passou: cada arquivo foi integralmente lido até EOF; contagens, índices, grupos, posições, normais e UV0 foram comparados com a geometria GLB transformada. Os índices/winding foram idênticos e os maiores erros float foram menores que `2.4e-9` em posição, `2.1e-10` em normais e `4.6e-10` em UV.

Isso **não comprova compatibilidade com o loader/renderizador do jogo**. O parser ignora os valores de `version` e `leftCoordSys`; unidade/handedness, convenção de textura, nomes e associação de recursos, materiais e transforms do catálogo não foram validados em runtime. P3 permanece pendente.

## Contrato binário observado no código-fonte

Referências lidas somente para consulta:

- `D:\Projetos\Games\Motor-Rock\src\Rock3dEngine\source\res\R3DFile.cpp` — SHA-256 `c14ca1e27828dbd65f8ab471cd112eaedb875d0d5b374bc3dc75c2bc7ba177f8`.
- `D:\Projetos\Games\Motor-Rock\src\Rock3dEngine\header\res\R3DFile.h` — SHA-256 `665c79f2909d04c68303f517f0f30058d5ac8300d55aa45028888d9f071b6bc5`.
- `Rock3dEngine/header/res/GraphResource.h` e `source/res/GraphResource.cpp` — layout de atributos, formato de índice e grupos.

`R3DMeshFile::LoadFromStream` lê, nesta ordem:

1. `int version`, `bool leftCoordSys`, `bool storedTexCoord`;
2. `int numVerts` e buffer contíguo de vértices, no formato selecionado: `vtPos3` (`D3DXVECTOR3`), `vtNormal` (`D3DXVECTOR3`) e UV0 opcional (`D3DXVECTOR2`);
3. `int numFaces` e três índices `D3DFMT_INDEX32` por face;
4. `int numMaterials` e registros de grupo `{int mathId, int sFace, int faceCnt}`.

No caminho lido, os grupos são ordenados por `mathId`; `sVertex` e `vertexCnt` são derivados pelo reader. `version` e `leftCoordSys` são lidos, mas não interpretados nem validados. `SaveToStream` está intencionalmente desabilitado por `LSL_ASSERT(false)`. O escritor experimental usa a ABI Windows testada pelo harness: `int32`, `bool` de 1 byte, `float32`, little-endian e índices de 32 bits. Os `static_assert` do harness verificam os tamanhos dos tipos nativos usados na leitura.

## Artefatos

### Entrada preservada

- [`vehicle-fixture.glb`](../../../../references/motor-rock/staging/p3b-fixture/vehicle-fixture.glb) — 22.744 bytes; SHA-256 `83afbd8e1c802b2556e658f0fe2ae8f79b2561c9d1b291d29741513a24d9e747`.
- [`fixture-manifest.json`](../../../../references/motor-rock/staging/p3b-fixture/fixture-manifest.json) — uma carroceria e quatro rodas, coordenadas Y-up e dimensões artificiais; `mathId` 1/2 são associações explícitas do teste, não material IDs de veículo real.

### Adaptador e harness

- [`adapt-p3b-glb-to-r3d.mjs`](../../../../references/motor-rock/adapt-p3b-glb-to-r3d.mjs) — serializador restrito ao fixture/manifest, writes exclusivos em staging e registro de hash/perdas.
- [`p3b-glb-r3d-mesh.mjs`](../../../../references/motor-rock/p3b-glb-r3d-mesh.mjs) — leitura Three.js e preparação das malhas/transforms por componente; rejeita atributos ausentes, material/grupo ambíguo e índices inválidos.
- [`p3b-harness/`](../../../../references/motor-rock/p3b-harness/) — `R3DFile.cpp` original compilado diretamente com um shim de armazenamento em memória limitado ao harness; não substitui nem altera o leitor.
- [`validate-p3b-r3d.mjs`](../../../../references/motor-rock/validate-p3b-r3d.mjs) — compila e executa o leitor original para cada artefato, compara conteúdo com a entrada GLB e registra hashes dos fontes consultados.


Em [`staging/p3b-run-001/`](../../../../references/motor-rock/staging/p3b-run-001/):

| Recurso visual | SHA-256 | Vértices | Faces | Grupo R3D |
|---|---|---:|---:|---|
| `body.r3d` | `b068eaff199a125f5e9bb4daf704581b7fe8b977958795c0f4a8d5af43ca536a` | 24 | 12 | `(mathId=1, sFace=0, faceCnt=12)` |
| `wheel.front.left.r3d` | `b4fca9277852425e35511b9f0fbbcb9e318efc0b7b41c69c7774d91d827d251a` | 100 | 64 | `(mathId=2, sFace=0, faceCnt=64)` |
| `wheel.front.right.r3d` | `b4fca9277852425e35511b9f0fbbcb9e318efc0b7b41c69c7774d91d827d251a` | 100 | 64 | `(mathId=2, sFace=0, faceCnt=64)` |
| `wheel.rear.left.r3d` | `b4fca9277852425e35511b9f0fbbcb9e318efc0b7b41c69c7774d91d827d251a` | 100 | 64 | `(mathId=2, sFace=0, faceCnt=64)` |
| `wheel.rear.right.r3d` | `b4fca9277852425e35511b9f0fbbcb9e318efc0b7b41c69c7774d91d827d251a` | 100 | 64 | `(mathId=2, sFace=0, faceCnt=64)` |

As rodas do fixture compartilham a mesma geometria local e, por isso, produzem bytes idênticos. A transformação/posição do nó de cada roda permanece fora do R3D; o arquivo descreve somente a malha visual local. O corpo tem o transform do componente aplicado aos vértices.

- [`adapter-manifest.json`](../../../../references/motor-rock/staging/p3b-run-001/adapter-manifest.json) — fonte, ABI/layout emitido, matrizes, contagens, bounds e hashes.
- [`loss-report.json`](../../../../references/motor-rock/staging/p3b-run-001/loss-report.json) — propriedades GLB não representadas e limites de uso.
- [`reader-validation.json`](../../../../references/motor-rock/staging/p3b-run-001/reader-validation.json) — hashes do leitor C++ original, harness/compiler, grupos e erros medidos.

## Validação executada

```text
node references/motor-rock/generate-p3b-fixture.mjs
node references/motor-rock/validate-p3b-fixture.mjs
node references/motor-rock/adapt-p3b-glb-to-r3d.mjs
node references/motor-rock/validate-p3b-r3d.mjs 'D:\Projetos\Games\Motor-Rock\src'
```

- Fixture GLB: reaberto com `GLTFLoader`; hash, cinco componentes, posições, normais, UV0, triângulos e bounds transformados conferidos.
- Harness: MSVC x64 14.51; compilou o `R3DFile.cpp` consultado junto ao harness e usou o método original `R3DMeshFile::LoadFromStream` para abrir cada R3D. O shim fornece apenas o contrato de armazenamento em memória e valida índices/grupos; não foi linkado o engine completo.
- Para os cinco recursos, hashes conferem com o manifesto, parser chega ao EOF, índices e winding são exatos, os grupos cobrem as faces e atributos/posições correspondem ao fixture dentro de tolerância `1e-6`.
- O relatório contém os erros máximos observados por arquivo. Não houve Blender.

## Perdas, limitações e segurança

- O fixture não usa Asset P2 real nem perfil mecânico P1; componente, medidas, mounts e material IDs são dados de teste.
- `version=1` e `leftCoordSys=false` foram escolhas explícitas do fixture. O reader aceita os bytes, mas não verifica semântica desses campos; compatibilidade de versão e handedness no jogo não está provada.
- Coordenadas GLB foram mantidas sem conversão (identidade Y-up). Não há prova de unidade, handedness, orientação de faces nem política de UV do renderizador Motor Rock.
- Só posição, normal e UV0 são escritos. PBR, texturas, alpha, tangentes, cores/atributos adicionais e extensões GLB são omitidos e constam no relatório de perdas.
- Cada arquivo contém um grupo contíguo. Múltiplos grupos, seams/material subsets e mapeamento para material libraries/DDS não foram exercitados.
- O harness compila a implementação original, mas usa um shim em vez da classe `MeshData` e das bibliotecas do engine. Confirma o contrato de leitura binária do método; não equivale a testar o runtime completo.
- Não houve instalação de R3D em catálogo, execução do Motor Rock, carregamento na garagem, teste de corrida ou validação de gameplay/física. Nenhuma saída deixou o staging.

Nenhum arquivo-fonte, asset, cadastro, parâmetro físico ou gameplay do Motor Rock foi alterado. Os fontes externos foram somente lidos e hasheados; build/harness e R3Ds foram escritos sob `references/motor-rock/staging/p3b-run-001/`. Nenhum commit, push ou merge foi realizado.

**Próximo gate:** validar, com autorização e runtime isolado, os recursos visuais concretos, `mathId`, versão/flags, coordenadas, UVs e transforms no loader/garagem do veículo-alvo, provando a não mutação dos arquivos físicos/gameplay. Até essa etapa, P3 permanece **pendente**.
