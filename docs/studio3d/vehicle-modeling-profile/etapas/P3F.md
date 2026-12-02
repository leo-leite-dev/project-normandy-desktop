# P3F — Conversão de controle offline dos R3Ds originais do Marauder

**Checkpoint Normandy:** `9f0dcf2` (`docs(studio3d): checkpoint P3E plano visual Marauder`)
**Escopo executado:** Gates 1 e 2 offline de P3E.
**Alvo:** `marauder.r3d` e `marauderWheel.r3d` originais do baseline P3C.
**Resultado:** conversão intermediária e validação estrutural aprovadas; compatibilidade visual em runtime não testada.
**P3:** permanece **pendente**.

## Resultado

Foi executada uma conversão de controle real, sem uso do fixture sintético P3B:

```text
R3D original → parse para BufferGeometry Three.js → GLB binário (GLTFExporter)
             → reload do GLB (GLTFLoader) → serialização R3D → leitor C++ original
```

O GLB foi materializado e reaberto; posições, normais, UV0, índices e primitive foram lidos da representação intermediária antes de serializar as novas saídas R3D. Portanto, a validação não é baseada em copiar os bytes de entrada. A serialização reproduziu por coincidência exata os bytes R3D de origem, o que é um resultado mensurado do round-trip, não o mecanismo da conversão.

| Recurso | SHA-256 original | GLB intermediário (SHA-256) | SHA-256 R3D reserializado | Vértices / faces | Erros máximos GLB→R3D / leitor C++ |
|---|---|---|---|---:|---:|
| `marauder.r3d` | `a1f3648c2c8c2595e394df58770c42f35a04b97c5d003cda093849f25d052708` | `d971b72b689af1e49e082f9d676b0ea0bb2fcedbe29594250c41a019e817e932` | `a1f3648c2c8c2595e394df58770c42f35a04b97c5d003cda093849f25d052708` | 6.652 / 4.566 | 0 / 0 |
| `marauderWheel.r3d` | `916b239a07f6e6ee031ebcb697f0d676a37e6a38dbc9219a0e31ec76500471c9` | `86af7042259606b4d8867072c462952083173fb3ad52f553e0012a3cead70914` | `916b239a07f6e6ee031ebcb697f0d676a37e6a38dbc9219a0e31ec76500471c9` | 1.414 / 784 | 0 / 0 |

As duas saídas têm `version=0`, `leftCoordSys=false`, UV0 presente e um grupo `(mathId=1, sFace=0, faceCnt=faces)`. Bounds, UV bounds, contagens, valores dos atributos e índices/winding coincidiram exatamente com a origem neste run (erro medido `0`, limite P3E `1e-6`). A validação do reader original consumiu os arquivos até EOF.

O manifesto completo, com tamanhos, hashes, bounds, grupos, validação por recurso, hash do harness/fontes do leitor e hashes dos recursos preservados, está em [`control-report.json`](../../../../references/motor-rock/staging/p3f-control-002/control-report.json). Os dois GLBs e os dois R3Ds convertidos estão no mesmo staging isolado: [`p3f-control-002`](../../../../references/motor-rock/staging/p3f-control-002/).

## Implementação

- [`convert-p3f-r3d-control.mjs`](../../../../references/motor-rock/convert-p3f-r3d-control.mjs) implementa o leitor estrutural do formato R3D de entrada, conversão de atributos/index buffer para `BufferGeometry`, exportação e reload do GLB, serialização R3D e comparação validada.
- O conversor valida os hashes de entrada do baseline P3C antes de converter, recusa staging não vazio para não sobrescrever evidência e grava saídas em `references/motor-rock/staging/p3f-control-002/`.
- A saída é serializada explicitamente com `version=0`, `leftCoordSys=false`, UV0 e grupo único `mathId=1`. Transform de nó GLB é identidade e nenhuma conversão de coordenadas é aplicada.
- A comparação chama `r3d-reader-harness.exe`, que executa `R3DMeshFile::LoadFromStream` original com o shim isolado de armazenamento do harness. O SHA-256 do executável usado é `64a59c483d2546c15cb0a229f806ed795a0e02db18c5b59da86275f87d78c4a1`; hashes de `R3DFile.cpp` e `R3DFile.h` foram conferidos contra P3B/P3C (`c14ca1e2…177f8` e `665c79f2…b6bc5`). O engine completo não foi linkado.

## Verificações executadas

Comando executado no checkpoint `9f0dcf2`:

```powershell
node references/motor-rock/convert-p3f-r3d-control.mjs
```

Resultado do comando: `offline-control-roundtrip-passed; runtime-visual-validation-not-run`.

- SHA-256 e estrutura das entradas conferidos com o inventário P3C.
- GLB 2.0 contém um mesh, um primitive triangular indexado, material neutro e atributos `POSITION`, `NORMAL`, `TEXCOORD_0`; GLTFLoader reabriu um mesh e um binding de material.
- Valores de posição, normal e UV0 foram comparados por vértice após reload GLB e após leitura da saída pelo parser C++; erro absoluto máximo em ambos os recursos: `0` (tolerância `1e-6`).
- Índices, ordem dos triângulos e winding são idênticos; um grupo `mathId=1` cobre todas as faces de cada saída.
- Bounds XYZ e UV0 recalculados coincidem com a origem; header é lido diretamente porque o reader C++ não expõe `version` nem `leftCoordSys` no resultado.
- Os hashes conferidos do DDS do Marauder, mounts `marauderWheel.txt`, arquivo alternativo `marauder.txt`, recursos Crush e XMLs `db.xml`, `game.xml`, `race.xml` e `garage.xml` correspondem ao baseline P3C. O conversor só lê esses itens e grava no staging Normandy.

Durante a primeira tentativa, uma asserção procurava grupo Three.js na geometria reaberta. Para um único primitive, GLTFLoader não cria `geometry.groups`; o grupo está representado pelo primitive GLTF. Essa validação foi corrigida para verificar a estrutura do GLB (um primitive/material) e o binding reaberto. O artefato incompleto da tentativa está preservado separadamente em `references/motor-rock/staging/p3f-control-001/` e não integra o run aprovado `p3f-control-002`.

## Materiais, perdas e limites

- O R3D não carrega nome de material, path de textura ou propriedades PBR. Para transitar pelo GLB foi usada uma materialização neutra, sem embutir o DDS; o target R3D continua com grupo `mathId=1`, enquanto a associação externa original continua dependendo das bibliotecas/código Motor Rock.
- `Data/Car/marauder.dds` permaneceu identificado pelo hash original (`9e6bb9c0c0829a02fc1cd3d18c43188944cc10555fb813c3c9b5c19d85837253`), mas não foi amostrado pelo GLB nem renderizado. Esta execução não prova UV no renderer, origem V, aparência do material ou atlas em runtime.
- Nenhuma escala, orientação, unidade, handedness, pivô, espelhamento, offset ou transform foi aplicado. Preservar as coordenadas de origem não calibra nem valida a convenção de coordenadas do jogo.
- `version=0` e `leftCoordSys=false` foram preservados/serializados conforme os assets; o parser original lê esses bytes, mas não valida a semântica nem garante que o binário/runtime alvo os aceite.
- O SHA R3D igual ao original não significa que o conversor copiou os bytes: os hashes e tamanhos distintos dos GLBs intermediários comprovam o percurso intermediário; os atributos e índices foram recuperados do GLB e escritos novamente pelo serializador.
- A igualdade estrutural offline não comprova associação real de material pelo loader, preview visual, versão/proveniência do runtime, isolamento de saves/configuração, física, gameplay ou segurança de cópias de runtime.

## Bloqueios e próximo gate

- Os Gates 1 e 2 de P3E passaram para esta conversão de controle offline. O Gate 3 (duas cópias independentes em D:, espaço total suficiente, isolamento de saves/configuração) e o Gate 4 (execução serial e captura visual) não foram executados.
- Não foi criada cópia de runtime e Motor Rock não foi executado. Não houve teste de garagem, renderização, corrida, física ou gameplay.
- Permanecem os bloqueios P3D: relação do pacote extraído com uma instalação/build exata, PDBs compatíveis e método não invasivo para observar descritores efetivamente carregados.
- O round-trip aprovado não equivale a converter um modelo GLB autoral: apenas transfere a geometria original para testar o pipeline de controle.

**Conclusão:** conversão e validação estrutural offline aprovadas para os dois R3Ds originais, dentro da tolerância e das limitações acima. Não declarar teste visual aprovado. **P3 permanece pendente** até os gates de runtime e demais critérios independentes.
