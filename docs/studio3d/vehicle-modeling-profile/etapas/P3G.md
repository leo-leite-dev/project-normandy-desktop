# P3G — Pré-voo de isolamento do runtime Marauder

**Checkpoint Normandy:** `5264c5f` (`feat(studio3d): checkpoint P3F conversao controle Marauder`)
**Base reutilizada:** P3A–P3F; esta etapa não repete a análise geométrica do R3D.
**Escopo:** inspeção estática e inventário somente leitura para preparar staging/runtime.
**Estado:** espaço para duas cópias confirmado; isolamento de todos os efeitos externos ainda não comprovado.
**P3:** permanece **pendente**.

## Decisão resumida

- O pacote é identificável como Motor Rock **1.20.0000** pelo banco MSI e pelos hashes do instalador/MSI e dos binários medidos. O conjunto canônico do diretório de aplicação tem **1.230 arquivos / 565.387.016 bytes**.
- Com **76.518.129.664 bytes livres** observados em D:, duas cópias canônicas exigem ao menos **1.130.774.032 bytes** de dados; sobrariam **75.387.355.632 bytes** antes de logs, relatórios e margem operacional. Há espaço suficiente no snapshot observado; confirmar novamente imediatamente antes de copiar.
- O código consultado grava a maior parte de configurações, banco mutável e perfis junto ao diretório do executável. Cópias físicas independentes, sem links, com processo e cwd apontados para cada cópia isolam esses caminhos locais de forma plausível.
- **Não é possível certificar isolamento completo ainda.** A correspondência do código-fonte com o binário permanece sem prova (P3D); não houve execução observada para excluir escritas de dependências, integração/conta externa ou Registro. Assim, criação de cópias/runtime e execução continuam gates futuros, não realizados ou autorizados nesta etapa.
- Os dois R3Ds P3F são byte-idênticos aos originais. Um teste futuro com eles exercitará somente o controle do runtime/cópias com o Marauder original; não valida modelo novo, conversão visual diferente ou física.

## 1. Identificação e tamanho do pacote

### Identidade observada

| Artefato | Evidência somente leitura |
|---|---|
| Instalador local `D:\Projetos\Games\Motor-Rock\downloads\Motor-Rock-v1.2.exe` | 441.114.909 bytes; SHA-256 `d7eb2da6163b905f1d68ecfe07a6a03d0df7cde42c03d04ec90536fd5cfc5d43` |
| MSI extraído `D:\Projetos\Games\Motor-Rock\downloads\Motor-Rock-Extraido\Motor Rock.msi` | 440.242.688 bytes; SHA-256 `9b47e4c4f8c9210a121a2d6e10bfdb7962392224b8632319f4a6d4ed0ee7a6aa`; ProductName `Motor Rock`, ProductVersion `1.20.0000`, Manufacturer `Yard Team` |
| Executável da árvore de assets | `MR.exe`, SHA-256 `256eb95d27c113ed2522b1e0f7e5ff392e0a88a9d8ac79c420b6fd751b7ea035` (P3C/P3D) |
| DLL principal da árvore de assets | `Rock3dGame.dll`, SHA-256 `e4fc555ddac580490dfae360a4b00f6baa1519864d067a0b1944bcb6fc0e6fd1` (P3C/P3D) |
| Fonte Motor Rock consultada | commit `13785ecf3651736acf765e64d0ed7c81c5044348`; não há evidência de que tenha produzido esses binários (P3D). |

O MSI foi aberto pelo Windows Installer em modo **somente leitura**. A tabela `File` contém 1.312 registros, 595.670.056 bytes no conjunto instalado completo. As entradas que descendem do diretório de aplicação do produto são **1.230 arquivos / 565.387.016 bytes**. Comparação dos caminhos relativos, contagem e tamanho do conjunto do MSI com os arquivos canônicos de `SourceDir/program files/Motor Rock` resultou em **0 ausentes, 0 extras e 0 diferenças de tamanho** (incluindo arquivos ocultos).

### Artefatos duplicados da extração

A pasta `SourceDir/program files/Motor Rock` tem 2.460 arquivos e 1.130.774.032 bytes porque também contém 1.230 nomes terminados em `.duplicate1`. Esses duplicados somam 565.387.016 bytes e cada um foi comparado com o arquivo sem sufixo correspondente: **todos são byte-idênticos**. Eles não aparecem como arquivos distintos na tabela `File` do MSI. A extração completa de `SourceDir` totaliza 1.191.340.112 bytes, exatamente duas vezes o total da tabela `File` do MSI.

Para o futuro staging, a origem canônica deve ser o conjunto de 1.230 caminhos do diretório de aplicação correspondente ao MSI, sem incluir os artefatos `.duplicate1`. Não usar a pasta duplicada inteira como medida de runtime. A tabela MSI `CreateFolder` inclui `Profile` dentro do `INSTALLDIR`; como esse diretório pode não existir no conteúdo extraído, o plano futuro deve recriar somente a pasta vazia separada dentro de cada cópia.

### Capacidade em D:

Snapshot consultado em D: sem gravações:

| Medida | Bytes | Aproximação |
|---|---:|---:|
| Diretório canônico Motor Rock, por cópia | 565.387.016 | 0,527 GiB |
| Duas cópias independentes | 1.130.774.032 | 1,053 GiB |
| Espaço livre observado em `D:` | 76.518.129.664 | 71,263 GiB |
| Livre após reservar somente os bytes das duas cópias | 75.387.355.632 | 70,210 GiB |

O cálculo exclui evidências, logs, metadados do filesystem e margem. Gate de capacidade para uma execução futura: medir de novo o tamanho e o espaço imediatamente antes de copiar e exigir `livre >= 2 × tamanho canônico + espaço de evidências + reserva operacional de 2 GiB`. Se o manifesto canônico ou o espaço livre mudar, recalcular; não apagar ou mover dados para liberar espaço.

O conjunto completo do MSI também contém 30.283.040 bytes fora do diretório de aplicação, incluindo componentes VC90 destinados ao Windows. **Não copiar esses arquivos para `Windows` nem executar o MSI/DXSETUP** no teste isolado: o MSI possui ações para instalar pré-requisitos e dados de Registro/WinSxS, efeitos globais que estão fora do escopo.

## 2. Onde o jogo lê e grava dados

As evidências abaixo vêm do código no checkout citado, não de observação dinâmica do executável distribuído.

### Persistência local junto ao executável

`LexStd/header/lslResource.h::GetAppPath()` usa `GetModuleFileNameW()` e extrai o diretório do módulo. `GetAppFilePath()` anexa o caminho relativo a essa pasta. `LexStd/source/lslResource.cpp::NewOutStream()` tenta primeiro esse caminho e, se falhar, tenta abrir apenas o nome relativo ao **cwd**. Portanto o procedimento de execução deve apontar tanto a imagem do processo quanto o cwd para a mesma cópia. Um caminho de imagem/cwd que resolva para a instalação original bloqueia o run.

O código identifica estes arquivos mutáveis ou dados de usuário no diretório da aplicação:

| Caminho relativo | Evidência de uso |
|---|---|
| `user.xml` | `World::Init` e `GameMode::LoadConfig` leem resolução/opções; `GameMode::Terminate` chama `SaveConfig()` e grava `user.xml`. Se não consegue abrir a configuração, `LoadConfig` reseta opções e cria arquivo novo. |
| `game.xml` | Dados do jogo; `LoadGameData` chama `ResetGameData` e salva se não abre. |
| `race.xml` | `Race::SaveLib()` grava a biblioteca/estado da corrida. |
| `Profile\<nome>.xml` | `Race::Profile::SaveGameFile()` grava o perfil; `LoadGameFile()` lê esse caminho. MSI declara criação do diretório `Profile`. |
| `achievment.xml` | `AchievmentModel::SaveLib()` grava estado de conquistas; o carregamento gera e salva defaults se o arquivo não abre. |
| `garage.xml`, `workshop.xml`, `tournamet.xml` | Código de `Race.cpp` lê e pode salvar dados de garagem/oficina/torneio. |
| `db.xml` | Base do jogo; se a carga falha, `DataBase::ResetDB()` reconstrói e grava no caminho do executável. Alteração desse arquivo bloqueia o teste. |

Esses arquivos estão presentes na árvore canônica do MSI; hashes e conteúdo de dados de usuário não foram reinterpretados nesta tarefa. Como o jogo pode escrever `user.xml` ao encerrar e regenerar outros XMLs se faltar dado, as duas cópias precisam começar com arquivos independentes e manifests próprios. Qualquer mutação permanece confinada à cópia que a produziu; a árvore fonte precisa continuar hash-idêntica.

### Caminhos externos, Registro e serviços

- Busca estática no código de `Rock3dGame` não encontrou chamadas diretas a APIs de Registro (`RegOpenKey`/`RegSetValue`), pastas conhecidas/AppData ou variáveis `%APPDATA%`/`%LOCALAPPDATA%`. Isso **não prova** ausência de efeitos indiretos de DLLs/Windows nem substitui monitoramento do processo.
- A tabela `Registry` do MSI contém 12 registros `Root=2` (HKLM) sob `SOFTWARE\Microsoft\Windows\CurrentVersion\SideBySide\Installations`, para Microsoft VC90 CRT/MFC/MFCLOC; há ações `ISInstallPrerequisites`/`SxsInstallCA`. São efeitos de instalação/pré-requisito, não evidência de gravação do jogo ao abrir. O MSI não foi executado; nenhuma chave do Registro foi consultada ou alterada nesta etapa.
- A fonte possui integração `STEAM_SERVICE` condicional: o define está comentado em `Rock3dGame/header/stdafx.h`, não aparece no `target_compile_definitions` do CMake consultado, e a import table da `Rock3dGame.dll` não lista `steam_api.dll`; nenhum `steam_api.dll` está na pasta de aplicação. Se habilitada em outra build, a fonte chama `SteamUserStats()->StoreStats()` e `Sync()` e pode alterar stats/conquistas remotas. Não foram encontrados calls `SteamRemoteStorage` na fonte consultada. Como o binário não foi vinculado ao checkout, o estado efetivo do recurso continua sem prova.
- Dependências PE lidas com `dumpbin /dependents`, sem executar o jogo: `MR.exe` importa `Rock3dGame.dll`, `MSVCP90.dll` e `MSVCR90.dll`; `Rock3dGame.dll` importa `d3dx9_43.dll`, `d3d9.dll`, `PhysXLoader.dll`, `X3DAudio1_7.dll`, `NetLib.dll` e CRT; `NetLib.dll` importa `IPHLPAPI`, `WS2_32` e `MSWSOCK`.
- Nesta máquina, `d3dx9_43.dll` e `X3DAudio1_7.dll` existem em `C:\Windows\SysWOW64`; PhysX é fornecido na pasta do produto. O CRT 9.0.30729.1 contido pelo MSI não está diretamente no `SysWOW64`, mas o sistema possui VC90 CRT 9.0.30729.9635 e política WinSxS que redireciona versões antigas, incluindo 9.0.30729.1, para essa versão. Isso sustenta disponibilidade estática de dependência, não comprova inicialização do binário.

## 3. Parecer sobre isolamento

### Isolamento de arquivos: possível se os gates forem cumpridos

O desenho tecnicamente adequado é duas cópias físicas completas do conjunto canônico do MSI, uma `baseline` e uma `candidate`, cada uma com seu próprio `Profile` vazio. Não usar hard links, symlinks, junctions, pastas compartilhadas ou diretórios de dados em comum. Iniciar diretamente `MR.exe` dentro da cópia, com cwd no mesmo diretório, sem launcher/updater/instalador. A associação arquivo mutável→diretório do módulo indica que isso separa as gravações locais previstas pelo código.

### Isolamento completo do sistema/conta: ainda não comprovado

Não é possível afirmar isolamento total sem execução instrumentada. Permanecem desconhecidos: comportamento exato do binário distribuído versus fonte, qualquer escrita indireta por dependências/driver, ativação efetiva do ramo Steam e chamadas externas na inicialização. O fato de não haver chamadas diretas de Registro/AppData na fonte não prova ausência de efeitos do processo completo.

Gate de bloqueio: não iniciar o runtime até haver plano aprovado para monitorar, durante uma execução isolada autorizada, eventos de arquivo e Registro do PID/imagem exatos (por exemplo, captura Procmon filtrada por processo e diferença de chaves antes/depois). Qualquer acesso de escrita fora das duas árvores de staging — especialmente instalação original, outra worktree, `%APPDATA%`, `%LOCALAPPDATA%`, Documentos/Saved Games, `Steam\userdata`, serviços ou HKCU/HKLM não allowlisted — interrompe a execução e bloqueia o gate. Não remediar copiando, apagando ou redirecionando estado real sem autorização própria.

## 4. Protocolo de hashes e execução exclusiva para etapa futura

1. **Fixar pacote:** registrar SHA-256 do instalador/MSI, ProductVersion, `MR.exe`, DLLs e um manifesto recursivo de cada arquivo do conjunto canônico (caminho relativo, tamanho, SHA-256). O manifesto deve obedecer aos 1.230 caminhos do MSI, sem os sufixos de extração `.duplicate1`. Recalcular no staging após cada cópia; igualdade requer mesmos caminhos, tamanhos e hashes, sem links.
2. **Baseline:** inventariar e hashear antes da execução. Após encerrar, comparar cada caminho. A cópia de origem fora do staging deve permanecer intocada.
3. **Candidate:** começar igual à baseline. No caso do P3F atual, `marauder.r3d` e `marauderWheel.r3d` são byte-idênticos à origem; assim, **não existe allowlist de diferença R3D nem modelo novo** neste run. Após executar, comparar hashes e registrar separadamente qualquer XML/save mutável dentro da candidate. Nenhum arquivo pode mudar na baseline fonte, no MSI, na instalação existente ou fora do staging.
4. **Allowlist de escrita local:** no máximo os arquivos de estado/configuração identificados na seção 2, somente dentro da cópia em execução e com origem/destino registrados. Mudança em `db.xml`, arquivos de catálogo/física, executável, DLL, assets, ou qualquer caminho não explicado bloqueia. Não comparar somente o hash agregado: listar cada caminho alterado.
5. **Exclusividade:** imediatamente antes de cada execução, verificar processos por imagem/caminho e PID. Se houver instância Motor Rock existente, aguardar; nunca encerrá-la. Iniciar baseline e candidate sequencialmente, sem sobreposição; executar diretamente o binário interno da cópia, com cwd nela; não abrir Steam/launcher/updater manualmente. Confirmar imagem real do processo e processo filho. Se o caminho divergir, houver relaunch externo ou a aplicação não terminar naturalmente, abortar sem matar processos alheios.
6. **Monitoramento:** capturar operações de arquivo e Registro filtradas ao PID e aos processos filhos; conferir caminhos externos, eventos de acesso a Steam/serviços e diferenças de Registro em escopo delimitado. Guardar logs/evidências fora das pastas de runtime. Nenhuma ferramenta de monitoramento, execução, instalação de dependência ou alteração do ambiente foi iniciada nesta etapa.
7. **Critério de parada:** qualquer falta de espaço, hash divergente, origem não rastreável, symlink/hard link, processo preexistente não identificado, persistência compartilhada, acesso fora do staging, dependência ausente que sugira instalar algo, escrita em Registro sem aprovação ou diferença não explicada bloqueia o run. Preservar evidências; não limpar estado automaticamente.

## 5. Limites do teste futuro com P3F

O P3F reserializou os R3Ds através de GLB, mas os dois SHA-256 de saída coincidiram com os originais: carroceria `a1f3648c…052708` e roda `916b239a…471c9`. Consequentemente:

- A comparação baseline/candidate atual não apresentará um modelo alterado nem diferença visual esperada.
- Uma eventual captura demonstrará, no máximo, que o pacote original é lido/renderizado naquele cenário e que a execução observada permaneceu confinada às cópias.
- Não demonstrará conversão visual diferente, aprovação de modelo novo, invariância de descritores/física, corrida ou gameplay.
- Para um candidato visual novo, seria necessário um recurso R3D com hash diferente, validação offline própria e revisão da allowlist; esta etapa não o cria nem o autoriza.

## Atividades somente leitura realizadas

- Inventário recursivo de tamanho/contagem das árvores já extraídas, leitura do MSI via Windows Installer `OpenDatabase(..., 0)`, comparação da tabela MSI com caminhos/tamanhos canônicos e leitura de hashes dos pacotes/binaries identificadores.
- Inspeção estática dos caminhos de persistência em `lslResource`, `GameMode`, `Race`, `World`, `DataBase` e `AchievmentModel`; buscas por APIs de Registry/AppData/Steam no código; leitura de dependências PE com `dumpbin` e verificação de presença de DLLs/manifestos WinSxS.
- Nenhuma cópia/diretório de runtime foi criada; nenhum executável de Motor Rock, MSI, prerequisite ou launcher foi iniciado; nenhum XML de usuário foi interpretado; nenhuma configuração, Registro, outra worktree ou instalação existente foi alterada.

**Conclusão:** duas cópias independentes do conjunto canônico cabem em D: e o código aponta para persistência local ao diretório do executável, desde que caminho e cwd sejam controlados. O isolamento completo do processo/sistema continua **não comprovado**, então execução ainda está bloqueada por monitoramento e proveniência do binário. P3 permanece **pendente**.
