# P3D — Proveniência binária e contrato de adaptação Marauder

**Checkpoint Normandy:** `0972cb08a47a2b241fdec0cd7b4e1ba3fafc345f` (`docs(studio3d): checkpoint P3C preflight Marauder`)
**Fonte Motor Rock consultada:** commit `13785ecf3651736acf765e64d0ed7c81c5044348` em `D:\Projetos\Games\Motor-Rock`
**Estado:** investigação estática concluída; relação fonte↔binário e observação de descritores em runtime continuam bloqueadas
**P3:** permanece **pendente**

## 1. Fonte, executável e DLL: evidências

### Evidências conclusivas sobre o pacote binário

As entradas extraídas do pacote foram inspecionadas com `dumpbin`, sem executar `MR.exe` nem `Rock3dGame.dll`:

- `MR.exe` importa `Rock3dGame.dll`; o pacote contém ambos. Isso confirma que pertencem ao mesmo conjunto de execução, não que vieram de um determinado commit de fonte.
- Os dois são PE32/x86 e reportam linker `9.00`. `MR.exe` tem timestamp PE `2014-02-15 12:55:54`; `Rock3dGame.dll`, `2014-02-15 13:46:09`.
- SHA-256 do pacote em `SourceDir/program files/Motor Rock`: `MR.exe` `256eb95d27c113ed2522b1e0f7e5ff392e0a88a9d8ac79c420b6fd751b7ea035`; `Rock3dGame.dll` `e4fc555ddac580490dfae360a4b00f6baa1519864d067a0b1944bcb6fc0e6fd1`.
- O projeto-fonte atual declara um alvo CMake `Rock3dGame` `SHARED`, que inclui as fontes listadas em `Rock3dGame`; isso explica o nome do artefato, mas não liga por si só o artefato de 2014 à revisão atual.
- A tabela de exports da DLL não expõe nomes `DataBase`, `LoadCar` ou `AddWheel`, logo não há ponto de inspeção simbólico exportado para esses métodos.

### Indícios — não provam qual fonte foi compilado

Os diretórios de debug gravados nas PE apontam para `c:\develop\lex\RRR3d\Release`:

| Binário | CodeView RSDS GUID | Age | PDB referido |
|---|---|---:|---|
| `MR.exe` | `EFB5CF47-136C-4852-9CC7-FFB01895E1AE` | 417 | `RRR3d.pdb` |
| `Rock3dGame.dll` | `DCB5B6EA-333D-4BA9-A285-7924480E5E3C` | 399 | `Rock3dGame.pdb` |

Não há PDB nem `.map` correspondente no checkout Motor Rock ou na árvore extraída consultados. O nome/caminho PDB, GUID/age, arquitetura, timestamp e linker são metadados úteis para localizar a build original; **não são prova** de que `DataBase.cpp` no commit `13785ec…` produziu essa DLL. Os PDBs também não foram encontrados na árvore consultada.

O `DataBase.cpp` de referência tem SHA-256 `0896b27ed0a1a429962b71f3e206587729499bd3ae2e4786f5e5cfab81686446` no inventário P3C; os hashes do executável e DLL estão no mesmo inventário. Não foi feito build nem comparação de código desassemblado nesta etapa.

### O que fecharia a correspondência

1. Obter os dois PDBs referidos e verificar GUID + age contra os registros RSDS das PE.
2. Verificar dentro dos PDBs os caminhos/checksums de fontes e compará-los aos arquivos do checkout; GUID/age sem source checksums ainda não identifica o conteúdo dos fontes.
3. Alternativamente, recuperar o ambiente e dependências históricos e fazer um build reproduzível da revisão candidata, comparando PE/sections, símbolos e código. Igualdade binária é prova forte; diferenças exigem comparação de funções e valores, não simples igualdade de timestamp.

Até uma dessas evidências, valores hardcoded no checkout são **evidência do fonte**, não confirmação dos valores compilados no `Rock3dGame.dll` distribuído.

## 2. Inspeção não invasiva de descritores carregados

Não foi encontrado export, PDB, map file ou relatório de telemetria no pacote que permita ler `CarDesc`/PhysX diretamente. O PE não expõe `DataBase::LoadCar`, `DataBase::AddWheel` nem os descritores; os PDBs que poderiam dar símbolos não estão disponíveis. `dumpbin` é somente estático e não consegue provar o objeto que o loader instanciaria.

O método futuro de menor intrusão, condicionado à recuperação dos PDBs **exatamente correspondentes** e autorização separada para executar as cópias isoladas, é um debugger x86 somente-leitura:

1. Validar GUID/age dos PDBs e símbolos/source checksums; não usar símbolos aproximados de outra build.
2. Em execuções sequenciais do runtime-base e do candidato, usar breakpoints de hardware (sem patch `INT3` no código) nos pontos após seleção do AABB em `DataBase::LoadCar` e após `descShapeWheel.radius`/suspensão serem preenchidos em `DataBase::AddWheel`.
3. Ler e salvar, sem escrever na memória do processo, os valores de `CarDesc`, `AABB` transformado, `NxBoxShapeDesc` e cada `NxWheelShapeDesc`, incluindo pontos ordenados, radius, massa/COM, escala/offset, curso/mola/amortecedor, flags e pose local. Encerrar cada processo antes de iniciar a próxima cópia.
4. Comparar esses dumps estruturados e assinar a captura com hashes dos binários, dados, perfil e R3Ds da execução.

Esse método ainda **não foi executado**: além da proibição vigente de executar o jogo, faltam PDBs compatíveis e não confirmei a disponibilidade de debugger/artefato de symbols apropriados. Sem PDBs, um debugger poderia mostrar memória bruta, mas localizar estruturas locais e provar que são os descritores usados exigiria reverse engineering/endereços não demonstrados. Instrumentar/recompilar a DLL ou inserir logging modificaria o objeto de validação e requer plano/autorização separados; não é tratado como observação equivalente.

Como referência apenas estática, P3C já identificou no fonte Marauder `bodyAABB` explícito, `wheelRadius=0.42947042`, massa/COM, quatro mounts e parâmetros de suspensão. Isso mostra que os fallbacks visuais não são tomados **se a DLL seguir esse fonte**, mas não substitui a observação dos descritores efetivos no pacote.

## 3. Adaptação do R3D experimental ao Marauder

| Campo | Marauder no pacote | P3B experimental atual | Tratamento antes de qualquer candidato |
|---|---|---|---|
| `version` | 0 nos R3Ds de carroceria/roda medidos | 1 | Emitir 0 para alinhar ao asset-base testado. O parser não interpreta a versão; aceitação runtime continua sem prova. |
| `leftCoordSys` / UV | `false` / UV0 presente | `false` / UV0 presente | Flag coincide, mas o parser a descarta; não usar a flag como definição de handedness. Preservar UV0. |
| `mathId` | grupo único `1` em `marauder.r3d` e `marauderWheel.r3d` | carroceria `1`, rodas `2` | Para o Marauder observado, produzir grupo único ID `1` em cada recurso. O writer P3B de fixture não é candidato instalável. |
| Recursos visuais | `Car\marauder.r3d` e um mesh compartilhado `Car\marauderWheel.r3d` | `body.r3d` + quatro arquivos de rodas sintéticos | O alvo requer uma carroceria e uma malha local de roda compartilhada; `marauderWheel.txt` conserva quatro mounts e ordem. Não gerar posições físicas a partir da geometria. |
| Materiais | Libraries `Car\marauder` e `Car\marauderWheel`; ambas usam `Car\marauder.dds` | materiais PBR sintéticos sem textura | R3D não contém nome PBR/texture path. Manter um grupo compatível `mathId=1` e uma associação explícita por recurso. UVs da geometria nova precisam ser deliberadamente mapeados ao atlas DXT3 1024² real ou a um atlas novo autorizado; não converter PBR para DDS por suposição. |

### Coordenadas: o que já é possível afirmar

P3C mediu os bounds e os pontos do Marauder. Para esse alvo específico, os mounts apoiam X longitudinal (dianteiras nos índices 0–1, X positivo), Y lateral (sinal separa lados) e Z vertical; a unidade não foi calibrada. Os R3Ds reais têm `leftCoordSys=false`, mas o `R3DMeshFile` não propaga nem interpreta esse valor.

Se a entrada GLB usar o contrato P1 observado (forward X, up Y), a correspondência de eixos candidata é `X_R3D = X_GLB`, `Z_R3D = Y_GLB`, `Y_R3D = s·Z_GLB`, com `s ∈ {-1,+1}` escolhido pela associação explícita roda esquerda/direita → ponto do `marauderWheel.txt`. Uma simples troca Y/Z tem determinante negativo; a matriz final determina se é necessário inverter winding. Transformar normais pela matriz normal correspondente. **Não fixar `s`, escala/unidades ou winding nesta fase:** falta um P1/GLB real do alvo, âncora de orientação inequívoca e validação do renderer. O `leftCoordSys=false` não resolve esses sinais.

O corpo deve receber apenas seu transform de componente aprovado, convertido pela matriz alvo. O recurso de roda fica em espaço local de pivô; posição, escala espelhada, offset visual e orientação da roda continuam a cargo do loader Motor Rock e de seus dados atuais. A hierarquia/pivôs não são persistidos no R3D.

### Materiais e limite de prova

`ResourceManager::LoadCars()` cria os materiais pelo código: `Car\marauder` usa `LoadCarLibMat(..., Car\marauder.dds)`; `Car\marauderWheel` usa `LoadImage2dLibMat(..., Car\marauder.dds)`. Ambos são recursos externos às malhas; o R3D guarda o grupo `mathId`, não a biblioteca ou textura. O atlas corporal usa quase toda a faixa UV0, enquanto a roda ocupa outra região medida. Isso identifica os recursos reais, mas não fornece uma função automática de UV para geometria nova. O mesh P3B (caixa/cilindros) e seus materiais de fixture não têm correspondência visual com o Marauder e não podem ser reaproveitados como export final.

## Bloqueios e limites desta fase

- PDBs de produção ausentes: fonte ↔ DLL não comprovado e não há símbolos confiáveis para observar os descritores carregados.
- O modo não invasivo proposto exige execução futura em cópias isoladas; não foi executado agora.
- A base R3D revela valores compatíveis de header/grupo, mas o leitor ignora `version` e `leftCoordSys`; matching dos samples não certifica o loader/renderizador.
- Não há perfil mecânico P1/GLB real do Marauder validado, medida de unidade/handedness, conversor de UV/material, nem prova visual de winding/orientação.
- Não foram gerados arquivos R3D, copiado runtime, instalado modelo, alterada física ou executado Motor Rock nesta investigação.

**Próximo gate:** recuperar os PDBs compatíveis (ou evidência de build reproduzível), definir observação de memória sem modificar binários, e obter GLB/P1 com mounts orientados para o Marauder. Qualquer execução futura exige autorização separada e continua restrita a cópias isoladas. **P3 permanece pendente.**
