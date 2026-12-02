# P3I — Plano de build reproduzível do RIFFSHOT RACING V2

**Checkpoint Normandy:** `a36ec48`
**Base documental:** P3H — destino RIFFSHOT RACING V2 e proveniência atual.
**Fonte prioritária:** worktree `feature/vehicles-3d`, HEAD `65124e5a4debf85c8ad79e85fda333d41ce5cd53`.
**Escopo:** investigação e plano. Nenhuma configuração CMake, cópia de dependência, compilação ou execução foi feita.
**P3:** permanece **pendente**.

## Estado e decisão

O commit e o preset da feature estão identificados, mas uma build limpa/reproduzível da própria branch ainda não está preparada: `feature/vehicles-3d` não contém `extern/`, cache CMake ou `bin/Release/RRR3d.exe`. O output que existe em `main/bin/Release` é uma build x86/Release com PhysX 2.8.3, mas seu CMake cache aponta para a worktree `main`, os timestamps dos binários antecedem o HEAD atual e não existe vínculo de revisão suficiente para usá-la como produto da feature.

**Plano recomendado:** compilar o commit exato da feature em uma worktree scratch destacada, separada da worktree com alterações locais, usando o preset validado `msvc-x86-physx283-release`. Os arquivos locais atuais serão preservados. Não usar `MR.exe` ou os runtimes Motor Rock 1.2.0 como destino.

## 1. Revisão e estado a congelar

| Campo | Valor observado |
|---|---|
| Raiz-fonte atual | `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles` |
| Branch | `feature/vehicles-3d` |
| Commit completo | `65124e5a4debf85c8ad79e85fda333d41ce5cd53` |
| Título/horário | `feat: add multi-worktree runtime tooling`, `2026-12-01 02:11:45 -0300` |
| Versão CMake do projeto | `RRR3D_VERSION=1.3.1` (versão declarada no fonte; não é uma versão PE confirmada). |
| Estado local existente | `.gitignore` e `ROADMAP.md` modificados; `docs/planet-rox-z7-prototype.md`, `docs/vehicle-engineering/`, `references/` e ferramentas locais não rastreados. Nenhum deles foi modificado nesta etapa. |

O `git status` não mostra mudanças locais em `src/`, `CMakeLists.txt` ou `CMakePresets.json`. O snapshot scratch deve partir do commit completo acima e não deve copiar/resetar a worktree atual. Se antes da build surgir alteração local em código, CMake, assets ou dependências, interromper e decidir explicitamente se entra numa nova revisão/patch de build; não incorporá-la silenciosamente.

O relato de 28/11/2026 em `README.md`/`ROADMAP.md` diz que o proprietário compilou 134 passos do preset e abriu um executável. Isso é evidência histórica **relatada**, não log reproduzível anexado ao HEAD atual; P3I não repete nem promove esse relato a validação desta revisão.

## 2. Toolchain e preset

### Configuração indicada pelo repositório

- CMake mínimo: 3.21; preset base usa Ninja.
- Preset de destino: `msvc-x86-physx283-release`; build preset com o mesmo nome; alvo `RRR3d`.
- Configuração: Release, target x86, PhysX 2.8.3 real (`RRR3D_PHYSX28_SHIM=OFF`), não o shim Bullet.
- Atenção: sem preset, `src/CMakeLists.txt` deixa `RRR3D_PHYSX_VER` no default `284`; escolher o preset explicitamente para selecionar `283`.
- CMake prevê PDB em MSVC (`/Zi`, `/DEBUG`, em `src/CMakeLists.txt`). MapEditor não é dependência do alvo `RRR3d`; não compilar o projeto inteiro para este aceite.

### Ferramentas vistas nesta máquina

| Ferramenta | Versão/caminho observado |
|---|---|
| CMake | 4.4.4 (maior que o mínimo 3.21). |
| Ninja | 1.13.2. |
| MSVC | 14.51.36231, compilador `Hostx64/x86/cl.exe`; target x86. |
| Windows SDK | CMake cache da build `main` aponta para Windows Kits `10.0.28000.0` (`mt.exe`). Fixar/registrar essa versão no ambiente scratch. |

O CMake cache existente em `main/build/msvc-x86-physx283-release` confirma essas opções, `CMAKE_HOME_DIRECTORY=D:/Projetos/Games/RIFFSHOT-RACING-V2`, Release e PhysX 2.8.3. Ele é somente referência de configuração: não reutilizar o cache nem copiar `build.ninja` de `main` para a feature, pois caminhos absolutos e `CMAKE_HOME_DIRECTORY` pertencem a outra worktree.

## 3. Dependências externas e bloqueios atuais

O checkout `feature/vehicles-3d` não tem diretório `extern/`, `.gitmodules` ou submódulos. Portanto as dependências não estão materializadas nem fixadas por conteúdo no commit. Há árvores ignoradas localmente em `main/extern` (aprox. 739.625.743 bytes no total, todas arquiteturas); elas não foram copiadas ou associadas a hashes completos nesta investigação.

| Dependência | Contrato observado | Estado na feature |
|---|---|---|
| PhysX SDK real | `extern/physx283`; headers identificam PhysX 2.8.3, build 4824; o preset exige libs x86 em `lib32`. O alvo liga `PhysXCooking`, `PhysXLoader`, `PhysXCore`, `Foundation`, `Framework`, `LowLevel` e `Opcode`. | Ausente. A árvore candidata de `main` contém `physx283` e também `physx284`; usar somente 2.8.3 após inventário/hash/licença. |
| Boost headers | Boost 1.69.0 em `extern/boost169/include`, necessário para APIs Asio antigas. `tools/setup-boost.py` baixa a versão 1.69.0, mas não fixa/verifica SHA-256 do tarball. | Ausente. Não executar o downloader até fixar origem, hash oficial/validado e hash da árvore extraída. |
| Ogg/Vorbis | Headers `extern/ogg`, `extern/vorbis`; libs estáticas `libogg.lib`, `libvorbis_static.lib`, `libvorbisfile_static.lib` em `lib32/{release,debug}`. A CMakeLists não fixa versão/hash desses pacotes. | Ausentes. A versão e a proveniência das cópias de `main/extern` precisam ser verificadas. |
| DirectX 9/D3DX | Headers e libs x86 sob `extern/directx`; `D3DX_SDK_VERSION=43`; links incluem `d3d9`, `d3dx9`, `dxerr`, `dxguid`, além de libs Win32 do SDK. | Ausente. A cópia local de `main/extern` contém os caminhos, mas não há manifesto de conteúdo/licença na feature. |
| Bibliotecas do Windows | `Iphlpapi`, `winmm`, `X3daudio`, `xinput`, `strmiids` e bibliotecas padrão do Windows são fornecidas pelo SDK/VS. | Presentes no toolchain host observado; fixar Windows SDK e VS/MSVC no manifesto da build. |

Sem os diretórios acima, a feature não configura o preset validado de forma autossuficiente. A existência de dependências em `main/extern` ou de binários em `main/bin/Release` não autoriza seu compartilhamento por link, não comprova hashes/licença e não os torna parte do commit da feature.

## 4. Diretório isolado proposto

O `CMakePresets.json` coloca o cache em `${sourceDir}/build/${presetName}`, mas o `CMakeLists.txt` também força executáveis e DLLs para `${PROJECT_SOURCE_DIR}/bin/Release`. Assim, usar um `-B` externo mantendo o source tree original **não isola todos os outputs**: ainda escreveria em `feature/vehicles-3d/bin/Release`.

Proposta futura, ainda não criada; o caminho foi consultado e não existe neste momento:

```text
D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles-build-65124e5a\
  build\msvc-x86-physx283-release\  # CMakeCache/Ninja/objetos
  bin\Release\                      # RRR3d.exe, DLLs, PDBs
  extern\                            # dependências locais, cada uma com hash/origem
```

Após autorização específica para preparar a build, criar uma worktree scratch **detached** do commit completo `65124e5a4debf85c8ad79e85fda333d41ce5cd53` nesse caminho; confirmar que o destino continua vazio antes de criá-la. Não usar `git clean`, reset, checkout, reconfigure ou output dentro da worktree original com modificações locais. Só então copiar para o `extern/` scratch as dependências autorizadas e previamente inventariadas, sem hard links/symlinks para `main` ou outras worktrees.

Comando de preparação apenas para essa etapa autorizada futura (não executado):

```powershell
git -C 'D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles' worktree add --detach `
  'D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles-build-65124e5a' `
  65124e5a4debf85c8ad79e85fda333d41ce5cd53
```

Com esse source root scratch, os comandos futuros documentados pelo preset seriam:

```powershell
Set-Location 'D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles-build-65124e5a'
cmake --preset msvc-x86-physx283-release
cmake --build --preset msvc-x86-physx283-release --target RRR3d --parallel 4
```

São comandos de plano, **não executados nesta etapa**. CMake binary tree e output `bin/Release` ficariam confinados ao scratch. A configuração de assets/cópia de `Data` é gate posterior separado; build compilada sem assets não prova carregamento R3D nem autoriza execução.

## 5. Evidência obrigatória de correspondência

### Fonte e ambiente

Antes de configurar, o pacote de evidência futuro deve conter:

1. Commit completo, branch de origem, raiz `git`, `git status --porcelain` da worktree original e do scratch; hashes dos arquivos locais alterados, se alguma mudança de fonte for excepcionalmente aprovada.
2. Manifesto SHA-256 por caminho do source tree/build inputs e dependências; sem arquivos de dependência não versionados sem hash/proveniência. Registrar versão, caminho e hash de CMake, Ninja, `cl.exe`, linker, Windows SDK e `CMakeCache.txt`.
3. Log completo de configure/build, preset exato, alvo `RRR3d`, arquitetura x86 e valores efetivos `CMAKE_BUILD_TYPE=Release`, `RRR3D_PHYSX_VER=283`, `RRR3D_PHYSX28_SHIM=OFF`.
4. Provar que o compile database/build log referencia arquivos sob a worktree scratch e bibliotecas da árvore `extern` scratch; rejeitar include/lib paths absolutos que apontem para `main`, `Motor-Rock` ou o source tree original.

### Executável, DLLs e PDBs

- Hash SHA-256 e tamanho de `RRR3d.exe`, `Rock3dGame.dll`, `NetLib.dll` e todos os PDBs produzidos; registrar timestamp/PE machine e imports sem executar o jogo.
- Confirmar `PE32/x86` em executável e DLLs. Para cada PE com CodeView, conferir RSDS GUID+age com o PDB correspondente; caminho PDB sozinho não é prova.
- Usar DIA/`llvm-pdbutil` disponível no toolchain para inspecionar módulos/compilação e checksums de fontes no PDB e compará-los com o manifesto de source. Se essa ferramenta não estiver disponível, registrar a limitação e não alegar associação completa PDB↔fontes.
- Fazer segunda build limpa do mesmo snapshot e das mesmas dependências no mesmo caminho scratch, preservando os outputs da primeira antes da limpeza local aprovada. Comparar SHA-256 de EXE/DLL/PDB. Se houver divergência por timestamps, GUIDs ou caminhos absolutos, documentar precisamente; não chamar de bit-a-bit reproduzível nem adicionar `/Brepro` ou alterar flags sem revisão/autorização.

### Assets R3D e catálogos

- Para qualquer runtime V2 futuro, gerar manifesto de `bin/Release/Data` com caminho relativo, tamanho, SHA-256 e papel no código (`DataBase::LoadCars`, `ResourceManager::LoadCars`, garagem/XML); os recursos realmente referenciados devem existir com casing/nome exatos.
- Excluir `.duplicate1` do mapa de recurso e não presumir que pares não medidos sejam idênticos. Verificar individualmente R3D, DDS/atlas, `Wheel.txt`, biblioteca de material e XMLs do cadastro que a build consome.
- Registrar hash do `R3DFile.cpp` compilado e dos R3Ds; header, `mathId`, número de grupos, contagens, bounds e UV0 devem ser validados offline pelo leitor correspondente. P3F só cobre o controle dos R3Ds Marauder byte-idênticos; não valida modelo alterado ou runtime.
- Bloqueios atuais de assets: `feature/vehicles-3d` não contém `Data/Car`; as dependências/asset origins estão em árvores locais ignoradas; os direitos de redistribuição permanecem pendentes; e o Marauder tem divergência fonte `.tga` versus assets/material `.dds` registrada em P3H.

## 6. Critérios de aprovação e bloqueios

**Aprovar “build reproduzível da feature” somente se:** (a) revisão/patch e inputs forem fixados; (b) scratch isolado e dependências com versões/hashes/proveniência confirmados; (c) CMakeCache e logs provarem x86 Release/PhysX 2.8.3 real; (d) EXE/DLLs e PDBs corresponderem por GUID/age e source checksums; (e) segundo build repetir os hashes, ou qualquer variância estiver explicada sem reivindicar reprodutibilidade binária; (f) manifesto dos assets efetivamente referenciados estiver completo e sem substituições implícitas.

**Bloquear se:** falta SDK/lib x86, Boost/DirectX/Ogg/Vorbis sem origem/hash, versão default 2.8.4, shim Bullet selecionado, cache copiado de outra raiz, output em worktree existente, source revision incerta, PDB sem correspondência, asset ausente/casing divergente, licença não resolvida ou mudança local que não esteja no snapshot autorizado.

### Bloqueios observados agora

- A feature branch está no commit exato, mas tem alterações locais em docs/tools/.gitignore; são preservadas. Não há build nem `extern/` no branch.
- Os pacotes necessários existem apenas como diretórios ignorados locais em `main/extern`, somando ~0,69 GiB entre variantes/arquiteturas. Não foi produzido manifesto hash integral nem revisão de licença/proveniência para esse conjunto.
- O Windows local tem CMake/Ninja/MSVC x86, mas a versão do SDK/toolchain deve ser registrada no scratch e fixada para a segunda build.
- A build `main/bin/Release` já encontrada não corresponde comprovadamente ao HEAD atual ou ao commit da feature; não usar seus cache, binários, PDBs ou assets como prova da nova build.
- Não há prova de Source↔PE/PDB completa para a revisão-alvo; os assets do Marauder têm origem histórica e a divergência `.tga`/`.dds` permanece.

**Conclusão:** a configuração a reproduzir é `msvc-x86-physx283-release`, alvo `RRR3d`, em um scratch worktree do commit `65124e5a...`; os outputs precisam ficar sob esse scratch devido aos caminhos fixos do CMake. A build não foi configurada nem compilada. Dependências externas e suas hashes/licenças precisam ser fechadas antes de executar o plano. P3 permanece **pendente**.
