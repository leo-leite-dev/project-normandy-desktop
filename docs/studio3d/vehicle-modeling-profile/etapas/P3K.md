# P3K — Proveniência e licenças das dependências RIFFSHOT V2

**Checkpoint Normandy:** `2129e78`
**Base local:** P3I/P3J; esta etapa não repete fingerprints nem testes de arquitetura.
**Fontes públicas consultadas:** NVIDIA, Microsoft, Boost e repositórios oficiais Xiph.
**Escopo:** somente leitura/pesquisa pública; sem downloads, cópias, instalações, compilação ou execução.
**P3:** permanece **pendente**.

## Conclusão executiva

As cópias locais em `main/extern` são candidatos técnicos para a build, mas SHA-256 local e pasta `lib32` não provam quem forneceu o pacote nem quais termos acompanham esses bytes. A worktree `feature/vehicles-3d` não tem `extern/`; portanto a build continua bloqueada até preparar um conjunto de dependências com origem, versão, hashes upstream verificáveis quando existirem e licenças/notices arquivados no scratch.

| Dependência local do P3J | Local build/teste | Redistribuição do RIFFSHOT V2 | Decisão P3K |
|---|---|---|---|
| **PhysX 2.8.3 build 4824** | O header local identifica a versão, mas a cópia não traz licença nem prova da origem oficial. A autorização de uso local dessa cópia específica não foi estabelecida. | **Bloqueada** até recuperar e revisar a licença/EULA exata do SDK 2.8.3 e as regras dos binários runtime que seriam distribuídos. A licença do PhysX atual não pode ser aplicada retroativamente. | Não copiar nem usar no scratch até prova documental de origem e direitos. Não substituir por 2.8.4, shim Bullet ou outra física. |
| **Boost 1.69 headers** | **Candidato condicional**: a versão macro local é 1.69, e o script do projeto aponta para o arquivo oficial 1.69.0. Falta comparar a árvore com um arquivo oficial autenticado e preservar a licença. | A BSL-1.0 permite cópia e distribuição sob suas condições; para headers/código-fonte distribuídos, incluir copyright e texto integral da licença. O binário sozinho tem a exceção de código-objeto gerado prevista no texto, mas isso não substitui notices das demais dependências. | Pode ser reutilizado após verificar arquivo upstream/hash, versão e incluir BSL-1.0 no pacote de notices. O script `setup-boost.py` atual não verifica SHA do tarball. |
| **DirectX 9 / D3DX9 SDK 43** | **Candidato condicional** para a build x86: a Microsoft confirma que o DirectX SDK June 2010 é legado/EOL e lista a versão 9.29.1962.1; o conteúdo local só evidencia `D3DX_SDK_VERSION=43`, não o arquivo de aquisição nem sua EULA. | **Não autorizado por esta evidência.** Os `.lib` usados na linkedição não equivalem à permissão para redistribuir o SDK ou qualquer DLL. Runtime D3DX/DirectX deve seguir a lista e os termos do DirectX End-User Runtime/Redist aplicáveis ao arquivo efetivamente empacotado. | Confirmar origem, EULA e quais runtime components serão distribuídos. Não executar instalador nem redistribuir o SDK por inferência. |
| **Ogg/Vorbis** | **Candidatos condicionais**: os repositórios oficiais publicam `COPYING` permissivo estilo BSD; as versões das cópias locais não foram identificadas e nenhum arquivo de licença acompanha as árvores P3J. | A licença oficial exige manter copyright, condições e disclaimer em redistribuições de código-fonte e reproduzi-los em documentação/outros materiais na forma binária; proíbe endosso usando nomes sem permissão. Aplicabilidade aos `.lib` locais depende de confirmar a versão/origem correspondente. | Fixar versões/tags e conferir as bibliotecas contra essas fontes oficiais; levar os `COPYING` correspondentes aos notices. Até lá, bloquear a liberação do build para distribuição. |

“Local build/teste” e “redistribuição” são decisões separadas: uma licença permissiva pode permitir compilação interna e impor notices para distribuição; uma ferramenta instalada ou biblioteca presente no disco não comprova nenhuma das duas. Também não fica autorizada a redistribuição dos assets Motor Rock de 2014 por esta análise das bibliotecas.

## Evidências das cópias locais reutilizadas de P3J

- As dependências estavam somente em `D:\Projetos\Games\RIFFSHOT-RACING-V2\extern`, ignorado pelo Git. Não havia cópias em `feature/vehicles-3d`, `.gitmodules` ou manifesto de aquisição.
- P3J já verificou localmente versão/arquitetura x86 e fingerprints dos arquivos. Esta etapa **não recalculou** hashes nem repetiu `dumpbin`; não há checksum upstream confiável para comparar com aqueles fingerprints.
- As árvores PhysX, DirectX, Ogg e Vorbis não continham `LICENSE`, `COPYING`, `NOTICE` ou EULA no inventário P3J. `boost169` contém apenas o subdiretório de headers usado pelo projeto, sem o arquivo BSL.
- `tools/setup-boost.py` usa `https://archives.boost.io/release/1.69.0/source/boost_1_69_0.tar.gz`, extrai somente `boost/` e valida macro/API; não fixa nem verifica o SHA-256 do arquivo baixado. Não foi executado nesta tarefa.
- O item `boost/version.hpp` comprova a versão declarada nos headers locais, mas sozinho não autentica o conteúdo inteiro. A versão/tag das cópias Ogg/Vorbis não aparece no CMake ou nos headers medidos.

## Fontes oficiais consultadas

1. [Boost Software License 1.0](https://www.boost.org/LICENSE_1_0.txt) — grant de uso, cópia, distribuição e obras derivadas; exige manter copyright e o texto completo da licença nas cópias/obras de código-fonte, com exceção explícita para obra somente em código-objeto executável gerado.
2. [Arquivo oficial Boost 1.69.0](https://archives.boost.io/release/1.69.0/source/boost_1_69_0.tar.gz) — URL citada pelo script do projeto; sua integridade deve ser conferida por hash antes de qualquer extração futura.
3. [Xiph Ogg `COPYING` no commit `be05b13e98b048f0b5a0f5fa8ce514d56db5f822`](https://github.com/xiph/ogg/blob/be05b13e98b048f0b5a0f5fa8ce514d56db5f822/COPYING) — commit upstream assinado/verificado que marca Ogg 1.3.6; os termos exigem copyright, condições e disclaimer em redistribuições.
4. [Xiph Vorbis `COPYING` no commit `c2aa86b05e981c96bf381fc6aa11cdd03eccc2fb`](https://github.com/xiph/vorbis/blob/c2aa86b05e981c96bf381fc6aa11cdd03eccc2fb/COPYING) — commit upstream consultado sem assinatura verificada; o arquivo mostra termos BSD-style com copyright Xiph. A versão da cópia local não está identificada.
5. [README NVIDIA PhysX no commit `7d6f6ac8b83e1610bdf715f1f2f1d6b718aee586`](https://github.com/NVIDIA-Omniverse/PhysX/blob/7d6f6ac8b83e1610bdf715f1f2f1d6b718aee586/README.md), [licença da subárvore `physx/`](https://github.com/NVIDIA-Omniverse/PhysX/blob/7d6f6ac8b83e1610bdf715f1f2f1d6b718aee586/physx/LICENSE.md) e [third-party notices](https://github.com/NVIDIA-Omniverse/PhysX/blob/7d6f6ac8b83e1610bdf715f1f2f1d6b718aee586/physx/THIRD_PARTY_NOTICES.md) — o upstream atual lista PhysX 5.13 e distingue licenças por componente: `physx/` source é Apache-2.0 e binários pré-compilados usam termos NVIDIA Omniverse. Isso não determina a licença do PhysX 2.8.3/build 4824 local.
6. [NVIDIA PhysX Developer](https://developer.nvidia.com/physx-sdk) — descreve o SDK atual como open source; não fornece neste conteúdo a licença histórica da versão 2.8.3.
7. [Microsoft DirectX SDK — Download Center](https://www.microsoft.com/en-us/download/details.aspx?id=6812) — versão 9.29.1962.1, June 2010, marcado como legado/EOL; orienta desenvolvimento moderno ao Windows SDK e runtime de jogos antigos ao DirectX End-User Runtime. A página consultada não apresenta a EULA completa nem a lista de redist licenciados do pacote local.

## Próximos gates, sem ação nesta etapa

1. Antes de materializar dependências no scratch P3I, obter a origem aprovada de PhysX 2.8.3 e seus termos exatos; se não houver autorização verificável, **bloquear** a build oficial, sem substituir o backend.
2. Para Boost, baixar somente após revisão/autorização, validar SHA-256 contra fonte oficial confiável, preservar o texto BSL e registrar hash da árvore extraída.
3. Para DirectX, identificar o pacote exato que originou os headers/libs, arquivar EULA e lista de componentes redistribuíveis; separar libs de build das DLLs runtime.
4. Para Ogg/Vorbis, fixar releases/tags, validar os `.lib` locais contra fontes ou pacotes oficiais correspondentes e anexar os `COPYING` corretos.
5. Depois de direitos e hashes confirmados, copiar fisicamente só as dependências x86 requeridas para o scratch, sem links para `main/extern`; gerar manifesto com caminho, versão, arquitetura, licença e SHA-256 por arquivo.
6. Obter aprovação separada antes de compilar; obter nova aprovação antes de empacotar/distribuir runtime, bibliotecas ou assets.

**Resultado:** há candidatos técnicos x86 para o preset, mas PhysX 2.8.3 e DirectX continuam sem prova dos termos das cópias locais; Ogg/Vorbis carecem de versão/origem; Boost requer validar a origem/hash do bundle e manter a licença. A permissão de distribuição não foi estabelecida. Nenhuma dependência foi baixada/copiada/instalada, nenhum build/jogo foi executado e nenhuma worktree foi alterada. P3 permanece **pendente**.
