# P3H — Ajuste do alvo: RIFFSHOT RACING V2

**Checkpoint Normandy:** `b2255a9`
**Destino oficial:** RIFFSHOT RACING V2, baseado no código Motor Rock.
**Worktree de veículos:** `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles`, branch `feature/vehicles-3d`.
**Estado:** inventário somente leitura e matriz de compatibilidade; nenhuma implementação ou execução.
**P3:** permanece **pendente**.

## Ajuste de escopo

O destino de integração é o **RIFFSHOT RACING V2**, não o executável histórico `MR.exe` do pacote Motor Rock. `MR.exe`/Motor Rock 1.2.0, a distribuição de 2014 e seus arquivos continuam sendo referências históricas e a origem dos assets já medidos; eles não são o runtime-alvo oficial para a próxima validação.

P3A–P3G continuam preservados sem edição. Este documento corrige a interpretação do destino e distingue a build atual de RIFFSHOT V2, a worktree de desenvolvimento `feature/vehicles-3d` e as cópias de runtime Motor Rock usadas nos experimentos históricos. A existência de um executável em `main/bin/Release` não prova que ele foi compilado do HEAD atual nem da branch `feature/vehicles-3d`.

## Identidade observada de V2 e da worktree

### Branch e estado de fonte

| Item | Evidência read-only |
|---|---|
| Worktree de integração | `D:\Projetos\Games\RIFFSHOT-RACING-V2-Vehicles` |
| Branch / HEAD da worktree | `feature/vehicles-3d` / `65124e5a4debf85c8ad79e85fda333d41ce5cd53` |
| Worktree principal | `D:\Projetos\Games\RIFFSHOT-RACING-V2`, branch `main`, HEAD `acee326024f4aa6edcf8c136ebbef7a15bef85f6` |
| Versão CMake declarada | `RRR3D_VERSION=1.3.1`; o PE não contém `FileVersion`/`ProductVersion` que identifique essa versão por recurso de versão. |
| Estado local de `feature/vehicles-3d` | Worktree já estava suja: `.gitignore` e `ROADMAP.md` modificados; `docs/vehicle-engineering/`, `references/` e ferramentas de teste/modelagem não rastreadas. Nenhum desses itens foi alterado ou descartado nesta revisão. |

`R3DFile.cpp`, `DataBase.cpp` e `CMakeLists.txt` têm os mesmos hashes em `main` e `feature/vehicles-3d`. `ResourceManager.cpp` e `Race.cpp` diferem entre as branches em mudanças de seleção de pilotos/UI e fluxo de menu; o bloco de carregamento dos meshes, bibliotecas e cadastro Marauder que foi comparado permanece igual. Portanto, as conclusões sobre esses arquivos R3D/cadastro valem estaticamente para ambas as árvores atuais, mas uma build compilada da feature branch não foi encontrada.

### Build V2 encontrada (worktree `main`, não `feature/vehicles-3d`)

Existe um conjunto em `D:\Projetos\Games\RIFFSHOT-RACING-V2\bin\Release` e o cache em `build\msvc-x86-physx283-release` aponta para essa raiz:

| Artefato/configuração | Identificação observada |
|---|---|
| Executável | `RRR3d.exe`, 442.880 bytes, SHA-256 `ccbe08ef97088b56dfd171cd33d3f2b8959896225d6674b2936f4d73e904d7c5`; PE32/x86, timestamp PE `2026-12-01 00:04:54Z`. |
| DLL principal | `Rock3dGame.dll`, 6.663.168 bytes, SHA-256 `a64d241c71353d881ff9a53057cffc79c9d9d3ab85c1bd05ef4039eb29e6fcc7`; PE32/x86, timestamp PE `2026-12-01 02:03:30Z`. |
| PDB/CodeView | Executável aponta para `main/bin/Release/RRR3d.pdb` (RSDS GUID `{8A190FA8-74AC-40B6-945D-F3C952461550}`, age 4); DLL aponta para `main/bin/Release/Rock3dGame.pdb` (GUID `{D3DB7797-9867-4F8B-A0A9-91D1904FD69E}`, age 90). |
| CMake cache | `CMAKE_HOME_DIRECTORY=D:/Projetos/Games/RIFFSHOT-RACING-V2`, Release, Ninja, MSVC x86 (`.../Hostx64/x86/cl.exe`), projeto 1.3.1, `RRR3D_PHYSX_VER=283`, `RRR3D_PHYSX28_SHIM=OFF` (SDK real, não shim Bullet). |
| Build da feature branch | Não encontrado: não há `feature/vehicles-3d/bin/Release/RRR3d.exe` nem `feature/vehicles-3d/build/msvc-x86-physx283-release/build.ninja`. `build/vehicle-lab-*` nela são artefatos de laboratório descritos nos relatórios 5.4.x, não uma build da branch V2. |

O caminho PDB e o cache identificam o diretório da build em `main`, mas não incluem um hash/commit de fonte. Os timestamps PE dos binários são anteriores ao commit atual de `main` (`acee3260`, 2026-12-01 04:51:10Z). **Não atribuir esses executáveis ao HEAD atual ou à feature branch sem uma evidência de build vinculada ao commit.** Nenhum binário foi iniciado nesta revisão.

## Código R3D, cadastros e recursos presentes no build V2

### Contratos no código

- `src/Rock3dEngine/source/res/R3DFile.cpp` mede 2.451 bytes e SHA-256 `c14ca1e27828dbd65f8ab471cd112eaedb875d0d5b374bc3dc75c2bc7ba177f8` nas árvores `main`, `feature/vehicles-3d` e no checkout Motor Rock consultado anteriormente. É o mesmo loader estático R3D: `version`, `leftCoordSys`, UV0 opcional, posição/normal, faces com índices de 32 bits e grupos `{mathId,sFace,faceCnt}`. `version`/`leftCoordSys` são lidos, mas não semanticamente validados pelo parser; `SaveToStream` continua desabilitado.
- `src/Rock3dGame/source/game/DataBase.cpp` mede 163.670 bytes e SHA-256 `0896b27ed0a1a429962b71f3e206587729499bd3ae2e4786f5e5cfab81686446` em `main`, `feature/vehicles-3d` e no checkout Motor Rock consultado. Isso confirma que os registros e as chamadas `LoadCar` medidas em P3C continuam os mesmos no código atual dessas worktrees.
- Para Marauder, a chamada estática é `LoadCar("marauder", "Car\\marauder.r3d", "Car\\marauderWheel.r3d", "Car\\marauder", "Car\\marauderWheel.txt", desc)`. A carroceria e roda são visuais; mounts, `CarDesc`, transforms, raio e suspensão permanecem contratos separados. Isso confirma compatibilidade **de chave/código**, não execução em runtime.
- `ResourceManager::LoadCars()` carrega esses meshes, associa `Car\\marauder` à biblioteca/atlas `Car\\marauder.dds` e `Car\\marauderWheel` à mesma DDS. O R3D mantém `mathId`; o nome da textura/material é externo ao mesh.

### Assets do output `main/bin/Release`

O executável resolve seus recursos relativos à pasta `bin/Release`; nela existe `Data/Car` com 164 arquivos (54.844.128 bytes), incluindo 82 nomes `.duplicate1`. Os arquivos canônicos de Marauder coincidem com os hashes já registrados no pacote histórico P3C:

| Recurso em `main/bin/Release/Data/Car` | SHA-256 | Relação com P3C |
|---|---|---|
| `marauder.r3d` | `a1f3648c2c8c2595e394df58770c42f35a04b97c5d003cda093849f25d052708` | Idêntico ao R3D original medido; 6.652 vértices, 4.566 faces, grupo `mathId=1` segundo baseline P3C. |
| `marauderWheel.r3d` | `916b239a07f6e6ee031ebcb697f0d676a37e6a38dbc9219a0e31ec76500471c9` | Idêntico ao original medido; 1.414 vértices, 784 faces, grupo `mathId=1`. |
| `marauder.dds` | `9e6bb9c0c0829a02fc1cd3d18c43188944cc10555fb813c3c9b5c19d85837253` | Mesmo atlas DXT3 1024×1024 identificado no P3C. |
| `marauderWheel.txt` | `f0dcd12f14a8d893e14e35e9bb2f5b899a3d252db4cdf144c05029456c24ec6d` | Mesmos quatro pontos ordenados do P3C. |
| `marauderCrush.r3d/.dds` | `be2abdc9…9e049f` / `bb83fa91…a9577` | Mesmos assets de destruição medidos no P3C; não são parte do collider principal. |

`db.xml` e `garage.xml` no output também têm hashes iguais aos do pacote extraído antigo registrados em P3C. O restante dos 82 arquivos principais e todos os pares `.duplicate1` não foi re-hasheado nesta etapa. A presença desses bytes no output V2 confirma que o pacote distribuído localmente ainda contém os recursos históricos, não que eles tenham uma nova origem/licença V2.

Há uma divergência de caminho a resolver: `Garage::LoadCars()` em `Race.cpp` referencia `Car\\marauder.tga` como textura de preview, mas não há `marauder.tga` em `bin/Release/Data/Car`; `ResourceManager` e `garage.xml` apontam para `.dds`. O preview do Motor Rock antigo em 5.4.2/5.4.3 não prova o comportamento desta build V2. Não renomear arquivos nem alterar catálogo para mascarar a diferença.

## Matriz de compatibilidade dos resultados P3A–P3G

| Resultado anterior | Reutilizável no RIFFSHOT V2 | Específico ao Motor Rock/pacote de 2014 | Exige revalidação no alvo V2 |
|---|---|---|---|
| **P3A — fronteira entre modelador e adaptador** | Separação entre visual, dados do veículo e física; manifest por recurso/hash; rejeição de mapeamento ambíguo. | Caminhos/nomes concretos de `Car\...`, `CarDesc`, slots e configuração descritos para Motor Rock. | Confirmar contrato final do exportador, catálogo e destino exato para a build/branch V2 escolhida. |
| **P3B — fixture GLB→R3D** | O formato de leitura/harness é pertinente ao mesmo `R3DFile.cpp` (hash idêntico). Comparação de índices, winding, normais, UV, limites e grupos continua uma boa validação offline. | A geometria do fixture, `version=1`, IDs de material do fixture e seus resultados não representam assets V2. | Validar o adaptador sobre os assets selecionados da build V2 e seu loader; o fixture não substitui isso. |
| **P3C — baseline Marauder** | Hashes/medidas dos recursos Marauder continuam diretamente aplicáveis aos arquivos do `main/bin/Release/Data/Car` que têm os mesmos SHA. O `CarDesc`/`LoadCar` estático é o mesmo código (hash idêntico). | Valores e pacote original de 2014 são específicos a esses arquivos/cadastro, não defaults V2 universais. | Proveniência de todo o conteúdo `Data/Car`, biblioteca efetivamente carregada e compatibilidade da build V2 ainda devem ser comprovadas por recurso; resolver `.tga` versus `.dds`. |
| **P3D — proveniência binária** | Princípio de não inferir a revisão-fonte a partir de nome/timestamp; o PDB/manifesto deve ser vinculado à build usada. | Assinaturas PE/timestamps e lacuna de PDB referiam-se ao pacote `MR.exe`/DLL de 2014. | A build V2 encontrada tem PDB e cache em `main`, mas timestamps antecedem o HEAD atual e não há commit stamp; ligar build↔fonte continua pendente. |
| **P3E — plano de teste** | Cópias isoladas, inventário/hash por caminho, allowlist, execução sequencial, PID/path e critério de aborto. | Tamanho do MSI 1.20.0000, paths/Registry e espaço estimado para a árvore do pacote 2014. | Redefinir staging usando o output V2/branch escolhido, assets presentes e saves/config próprios dessa build. |
| **P3F — round-trip de controle** | O pipeline R3D→GLB→R3D preservou semântica para os dois hashes; ambos são exatamente os R3Ds atualmente encontrados no output `main/bin/Release`. | Os bytes testados são assets originais de 2014; a conversão retornou byte-idêntica e não produziu visual diferente. | Nenhuma validação do loader V2 foi feita pelo round-trip; a feature branch não tem build própria. O resultado não aprova modelo novo nem física. |
| **P3G — saves/Registro e tamanho** | Verificar caminhos reais de persistência, links, allowlist e hash antes/depois é reutilizável como método. | Identidade MSI, tamanho do pacote, actions de instalação, Registro e hashes calculados para o runtime 2014. | A persistência da build V2 e o caminho isolado da saída V2 precisam ser fixados para o executável/commit de teste; não transferir sem verificação os diretórios do jogo antigo. |

## Escopo correto e gates restantes

1. **Alvo oficial:** RIFFSHOT RACING V2. `MR.exe` e o `RRR3d.exe` 1.2.0 do relatório 5.4.3 são somente referências históricas; os testes antigos não são validação da build V2.
2. **Fixar a fonte de build:** escolher e registrar o commit exato da worktree `feature/vehicles-3d` (ou uma revisão integrada à `main`), produzir a build isolada dessa fonte somente após autorização e registrar hashes/PDB/CMakeCache. O executável de `main/bin/Release` encontrado não é prova de build da feature nem do HEAD atual.
3. **Fixar o conjunto de assets:** inventariar por caminho e SHA-256 a árvore efetivamente usada sob `bin/Release/Data`, separar arquivos canônicos de `.duplicate1`, identificar licença/origem e confirmar os mesmos XMLs/catálogos da build selecionada. Não copiar ou reempacotar nesta etapa.
4. **Fechar o contrato Marauder:** confirmar no loader V2 o caminho de carroceria/roda, atlas/DDS, UV e `mathId`, inclusive a referência `.tga` da garagem; não alterar `CarDesc`, física, catálogo ou saves para acomodar o teste.
5. **Somente depois**, planejar validação visual com a build V2 identificada, duas cópias/saves compatíveis e gates de processo/hashes. O P3F byte-idêntico permanece apenas conversão de controle; qualquer modelo alterado precisa de aprovação e validação própria.

## Auditoria desta revisão

- Foram consultados `git worktree list/status/log`, CMake cache/presets, PE/PDB metadata via `dumpbin`, hashes de fontes e dos assets Marauder no output V2; nenhum executável foi iniciado.
- A worktree `feature/vehicles-3d` já tinha mudanças locais e artefatos de laboratório sem commit; foram preservados. `main` não mostrou alterações rastreadas no snapshot consultado.
- P3A–P3G e os relatórios 5.4.x foram apenas lidos/reaproveitados; não foram reexecutados. Nenhuma outra worktree, build, asset ou histórico foi alterado.

**Conclusão:** o alvo fica corrigido para RIFFSHOT RACING V2. O código-fonte atual compartilha integralmente o parser R3D e o cadastro Marauder legacy; o output `main/bin/Release` contém os mesmos R3Ds/DDS/TXT medidos no pacote antigo. Ainda não existe evidência de build `feature/vehicles-3d` nem validação desses recursos no runtime V2 vinculado a commit exato. P3 permanece **pendente**.
