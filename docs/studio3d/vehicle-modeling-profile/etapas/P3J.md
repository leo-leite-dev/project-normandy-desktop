# P3J — Pré-voo somente leitura das dependências de build V2

**Checkpoint Normandy:** `aa3efd3`
**Base:** plano de build P3I; dependências inspecionadas nas cópias locais de `D:\Projetos\Games\RIFFSHOT-RACING-V2\extern`.
**Alvo planejado:** commit `65124e5a4debf85c8ad79e85fda333d41ce5cd53`, branch `feature/vehicles-3d`, preset `msvc-x86-physx283-release`.
**Estado:** versões/arquitetura e fingerprints locais levantados; origem/licenças e staging isolado continuam pendentes.
**P3:** permanece **pendente**.

## Resultado resumido

- As árvores de dependência existem apenas sob o `extern/` ignorado de `main`; `feature/vehicles-3d/extern` não existe. `.gitmodules` e submódulos não foram encontrados.
- As cópias locais contêm PhysX **2.8.3 build 4824**, Boost headers **1.69**, DirectX/D3DX9 SDK version **43**, e bibliotecas x86 de Ogg/Vorbis. `dumpbin /headers` identificou todos os objetos das bibliotecas conferidas em `lib32` como x86, sem membros x64.
- Foram calculados SHA-256 por arquivo para as cinco árvores candidatas e fingerprints agregados. Esses hashes identificam os bytes locais; não há checksums oficiais anexados para comprovar que vieram de um pacote upstream íntegro.
- Não encontrei arquivos de licença dentro das árvores copiadas de PhysX, DirectX, Ogg e Vorbis; a pasta Boost contém somente headers, sem o texto da licença. Direitos de uso/redistribuição não ficam comprovados por versão ou hash.
- **Conclusão prática:** as cópias locais são candidatas tecnicamente compatíveis com o preset x86/PhysX 2.8.3, mas não estão liberadas para uma build reproduzível até fixar proveniência, hashes de referência e licença, e materializá-las no scratch aprovado. Nenhuma dependência foi copiada, baixada, instalada ou compilada nesta etapa.

## 1. Preset e dependências exigidas

O preset apropriado continua sendo `msvc-x86-physx283-release`; não usar o default da variável PhysX, que é `284`, nem o shim Bullet. O alvo é `RRR3d`, Release, arquitetura x86. CMake atual 4.4.4, Ninja 1.13.2, MSVC 14.51.36231 e Windows SDK 10.0.28000.0 foram observados no cache/build local de `main` em P3I; esses valores ainda precisam ser capturados novamente no scratch futuro.

O código CMake referencia:

- `extern/physx283/include` e variantes, `extern/physx283/lib32` — bibliotecas `PhysXCooking`, `PhysXLoader`, `PhysXCore`, `Foundation`, `Framework`, `LowLevel`, `Opcode` e `legacy_stdio_definitions`;
- `extern/boost169/include` — headers Boost/Asio, sem biblioteca Boost a linkar;
- `extern/ogg/include`, `extern/ogg/lib32/{release,debug}` — `libogg.lib`;
- `extern/vorbis/include`, `extern/vorbis/lib32/{release,debug}` — `libvorbis_static.lib` e `libvorbisfile_static.lib`;
- `extern/directx/include`, `extern/directx/lib32` — `d3d9.lib`, `d3dx9.lib`, `dxerr.lib` e `dxguid.lib`, além das libs do Windows SDK.

## 2. Inventário e hashes das cópias locais

Os tamanhos/contagens abaixo são somente leitura da árvore em `main/extern`. SHA-256 agregado é uma **impressão digital local** calculada sobre os arquivos ordenados por caminho relativo; cada linha agregada é `caminho relativo + NUL + tamanho decimal + NUL + SHA-256 do arquivo + LF`. Foi gerado com Node `v24.19.0` e ordenação `localeCompare` do ambiente. Não é assinatura nem checksum oficial do fornecedor.

| Cópia candidata | Arquivos | Bytes | SHA-256 agregado local | Versão identificada |
|---|---:|---:|---|---|
| `physx283` | 217 | 580.580.232 | `35248ec378da88bccf71f504583b83a67db086f549e9977822981a79f12a36c0` | 2.8.3, build 4824, por `NxVersionNumber.h`/`NxBuildNumber.h`. |
| `boost169` | 13.606 | 127.328.268 | `358e7c86b2fde753a8ae55e75d301f61865531b04aeaa6d97682d338e7b2fc80` | `BOOST_LIB_VERSION="1_69"`; headers-only. |
| `ogg` | 7 | 424.256 | `95e1f5af88f9142ada994d91386102b859bab4c0fe6fcb8f063c795245e464c1` | Versão do pacote não declarada nos arquivos/CMake inspecionados. |
| `vorbis` | 11 | 9.601.419 | `4c6e2dedf4fcb30c3ded0b868f7bcad5ef21c937e901d7ce172e874e152df62f` | Versão do pacote não declarada nos arquivos/CMake inspecionados. |
| `directx` | 134 | 21.691.568 | `5298fe6682ebfe33401c49f50ae17e10a98fb3ae588f2ed9b931af01d34161b8` | `D3DX_SDK_VERSION=43`; a revisão exata do pacote DirectX não está marcada. |

### Amostras críticas e verificação de arquitetura x86

`dumpbin /headers` foi usado nas bibliotecas x86 listadas; todas as entradas de objeto reconhecidas eram `14C machine (x86)`, com zero objetos x64/arquitetura diferente nos arquivos medidos.

| Dependência / arquivo | SHA-256 local | SHA-256 do arquivo |
|---|---|---|
| PhysX `include/Foundation/NxVersionNumber.h` | versão 2.8.3 | `f265876c6a8c0535a6ed492dfea1b2253e5d366fb3622ef2d53097ddf64b42b6` |
| PhysX `include/Foundation/NxBuildNumber.h` | build 4824 | `b63d3f7cd8d99a421fd714769cb662831753181aba8317e82c4a151ed3df7009` |
| PhysX `lib32/PhysXLoader.lib` | 2 objetos x86 | `57931aed637607d40ff0b38d076f3132dcaa2741196ce68317b91556f2806ce7` |
| PhysX `lib32/PhysXCooking.lib` | 82 objetos x86 | `ee339f00faea62ab5f28e0b36a59745173be26763309cfcaeefd238c90d6733e` |
| PhysX `lib32/PhysXCore.lib` | 206 objetos x86 | `aea0e87aa96e458541e4f02a5833dba6dab4648f3f4edf4778fc538c0f49d954` |
| PhysX `lib32/Foundation.lib` / `Framework.lib` | 23 / 7 objetos x86 | `60a554a2d3fceb0fe98e1f9a758f4d65f2d6ca600c39aaa6523309fc00274a9f` / `d2da200175ad1c55ccd8c20fabcadbfcf836ee9e33ef59ebe89ec6f8b732a544` |
| PhysX `lib32/LowLevel.lib` / `Opcode.lib` | 100 / 61 objetos x86 | `eb263b45604fdfcc9a7383e57a9a0f32778ecce955a7812a211a440d015bd6b3` / `814067ca872a95966ed5247736ee7551ed4e7723a47db445b1e4dd914f90a01a` |
| Boost `include/boost/version.hpp` | Boost 1.69 | `4c32466a31373f045a076982a9b4877137b58b8fb779c4b607924e76056aa3ce` |
| Boost `include/boost/asio/basic_socket_acceptor.hpp` | contém API antiga `get_io_service` | `41a3841205b0f17d2e214f63348582423551f3dc126b150ef09b599257b45ab4` |
| Ogg `lib32/release/libogg.lib` | 2 objetos x86 | `9caf6a692b6daf14f0f8af070533a7e4e80a29dd39162fe7c5c610090422ec5f` |
| Vorbis `lib32/release/libvorbis_static.lib` / `libvorbisfile_static.lib` | 21 / 1 objetos x86 | `2a97c9eefa038c2bf34af43b0e21bdf8bec268ae97e90495079a191f0059b589` / `62aaa48e9e70cd4ace047c4ba74a3c5978a38d152edba82bded88b87b0d12a7f` |
| DirectX `lib32/d3d9.lib` / `d3dx9.lib` | 3 / 3 objetos x86 | `d56bc70d6e8ae71594262434a3c1dee2c6dfacbfea11bc43568b8ac4e1631fc1` / `0b1cd009d5e5ed15080c4d7ad0245a273242da07e0747921e80ac3ccf9bc0fc2` |
| DirectX `lib32/dxerr.lib` / `dxguid.lib` | 2 / 4 objetos x86 | `f7bb9181f5e450285e00d2cf4581a51d96c9f287dfe71f1b2c5977ca3de2686c` / `2980caa0e1508434f235e508774cd04ba10c7307ac1ac6cd9882c27af3d5a905` |

## 3. Origem, licença e possibilidade de reutilização

As cópias examinadas estão no `extern/` ignorado da worktree `main`; não estão presentes em `feature/vehicles-3d`, não são submódulos e não há manifesto de importação. Nenhum arquivo com nome de licença/NOTICE foi localizado dentro das cinco árvores copiadas. Os hashes acima identificam o estado atual, mas sem checksum upstream, assinatura, URL de aquisição e licença anexada não autenticam sua origem nem autorizam redistribuição.

| Dependência | Classificação | Licença/origem e bloqueio |
|---|---|---|
| PhysX 2.8.3 build 4824 | **Candidato tecnicamente compatível**: header e libs x86 conferem com o preset. Não substituir por 2.8.4. | Cópia local sem licença/proveniência registrada. Exigir fonte de aquisição, hash/manifesto completo e revisão da licença PhysX antes de copiá-la ao scratch. |
| Boost headers 1.69 | **Candidato tecnicamente compatível**: versão correta para as APIs Asio usadas, sem libs binárias na configuração. | `tools/setup-boost.py` usa URL de arquivo 1.69.0, mas não verifica hash do tarball; a cópia presente não inclui texto de licença. Fixar archive SHA de origem e registrar Boost Software License 1.0 junto ao pacote. |
| DirectX 9/D3DX9 SDK 43 | **Candidato x86**: headers/libs necessários estão no `main/extern/directx`; objetos das libs `lib32` são x86. | Revisão do SDK e origem da cópia não identificadas; EULA/licença não está na árvore. Confirmar versão e direitos de uso antes de reutilizar ou redistribuir. |
| Ogg/Vorbis | **Candidato x86**, mas versão ainda não identificada por metadata do pacote. | Cópias sem licença, versão upstream ou origem documentada. Obter release/tag, checksums e licenças correspondentes antes de aceitar como dependências reprodutíveis. |

**Pode ser reaproveitado como referência local:** hashes/arquitetura dos bytes existentes e a identificação PhysX 2.8.3/Boost 1.69/D3DX43. **Não pode ser considerado fechado para build ainda:** proveniência confiável, licença documentada e materialização no scratch isolado. O conteúdo de `main/extern` não deve ser referenciado diretamente pelo build da feature nem alterado nesta fase.

## 4. Materialização e build futura isolada

Após autorização específica, o scratch worktree detached do commit de `feature/vehicles-3d` receberia cópias físicas sem hardlinks das dependências aprovadas sob `extern/`. Antes e depois da cópia, comparar manifesto por caminho, tamanho e SHA-256 com estas impressões locais e com hashes upstream confiáveis, quando disponíveis. Boost deve ser verificado antes de extrair; não executar `setup-boost.py` sem hash aprovado. Rejeitar dependência adicional, DLL x64 em pasta x86, licença ausente ou arquivo que divergir sem explicação.

Com dependências resolvidas, configurar pelo preset explícito `msvc-x86-physx283-release`, e compilar apenas `RRR3d` no scratch conforme P3I. Preservar logs/CMakeCache, `compile_commands.json`, versão/hashes de ferramentas, hashes PE/DLL/PDB e `RSDS GUID+age`. Comparar os fontes registrados no PDB com o commit/manifesto; fazer uma segunda build controlada antes de reivindicar reprodutibilidade binária. Copiar assets R3D/DDS/XML para runtime é uma autorização/gate separado e não faz parte deste plano.

## 5. Bloqueios e estado final

- `feature/vehicles-3d` segue sem `extern/`; a configuração não é autossuficiente.
- PhysX 2.8.3, Boost 1.69, DirectX 9, Ogg e Vorbis existem somente em árvores locais ignoradas de `main`; não foram copiados ou instalados.
- SHA-256 local foi medido e arquitetura x86 verificada nas bibliotecas `lib32`, mas hashes oficiais/origem/licenças não foram estabelecidos para o conjunto completo.
- O preset pode ser fixado, porém o build scratch e a correspondência executável↔PDB↔fontes↔assets ainda não existem para o commit da feature.
- A revisão não compilou, executou o jogo, baixou/instalou dependências, copiou arquivos nem alterou worktrees. P3 permanece **pendente**.
