# P3C — Pré-voo de runtime para o Marauder

**Checkpoint Normandy:** `14ccb25bab939d9d3023a5a8ea375fbb4481e22f` (`feat(studio3d): checkpoint P3B adaptador GLB R3D`)
**Checkout Motor Rock inspecionado:** `D:\Projetos\Games\Motor-Rock`, commit de fonte observado `13785ecf3651736acf765e64d0ed7c81c5044348`
**Estado:** pré-voo estático registrado; nenhuma cópia de runtime criada e nenhum jogo executado
**P3:** permanece **pendente**

## Veículo-base e proveniência

O alvo selecionado é o veículo de catálogo **`marauder`**. `DataBase::LoadCars()` constrói seu `CarDesc` e chama `LoadCar("marauder", "Car\\marauder.r3d", "Car\\marauderWheel.r3d", "Car\\marauder", "Car\\marauderWheel.txt", desc)`. A fonte de assets observada é o conteúdo extraído do pacote em `downloads/Motor-Rock-Assets/SourceDir/program files/Motor Rock`; ele contém `MR.exe`, `Rock3dGame.dll`, DLLs PhysX e os recursos abaixo. Isso identifica uma cópia-base concreta por hashes, mas ainda não demonstra qual release foi instalado/usado anteriormente nem que o fonte do commit indicado foi compilado nesses binários.

O inventário somente-leitura está em [`asset-baseline-14ccb25.json`](../../../../references/motor-rock/staging/p3c-preflight/asset-baseline-14ccb25.json), gerado por [`inspect-p3c-baseline.mjs`](../../../../references/motor-rock/inspect-p3c-baseline.mjs). O relatório inclui hashes SHA-256 do executável/DLLs relevantes, XMLs de catálogo/configuração, código e assets do Marauder, além da leitura de R3D feita pelo harness P3B. `db.xml` e arquivos de usuário não foram interpretados para inferir tuning; os valores mecânicos abaixo vêm do `CarDesc` construído no código.

## Recursos, materiais e convenções observadas

| Papel | Recurso e hash SHA-256 | Leitura estática |
|---|---|---|
| Carroceria | `Data/Car/marauder.r3d` — `a1f3648c2c8c2595e394df58770c42f35a04b97c5d003cda093849f25d052708` | Header `version=0`, `leftCoordSys=false`, UV0 presente; 6.652 vértices, 4.566 faces, grupo `mathId=1`; bounds X `[-1.558813, 2.063797]`, Y `[-0.781969, 0.836399]`, Z `[-0.599422, 0.912136]`. |
| Roda visual compartilhada | `Data/Car/marauderWheel.r3d` — `916b239a07f6e6ee031ebcb697f0d676a37e6a38dbc9219a0e31ec76500471c9` | Header igual; 1.414 vértices, 784 faces, grupo `mathId=1`; bounds X `[-0.449093, 0.450065]`, Y `[-0.275597, 0.274825]`, Z `[-0.449649, 0.449649]`; UV0 presente. |
| Pontos de montagem ordenados | `Data/Car/marauderWheel.txt` — `f0dcd12f14a8d893e14e35e9bb2f5b899a3d252db4cdf144c05029456c24ec6d` | `(0.919, 0.754, -0.25)`, `(0.919, -0.754, -0.25)`, `(-0.8, 0.754, -0.25)`, `(-0.8, -0.754, -0.25)`. O loader preserva essa ordem; índices 0 e 1 são direcionáveis/front. Não reordenar. |
| Textura compartilhada | `Data/Car/marauder.dds` — `9e6bb9c0c0829a02fc1cd3d18c43188944cc10555fb813c3c9b5c19d85837253` | DDS 1024×1024, DXT3. O código registra essa imagem tanto para o material `Car\\marauder` quanto para `Car\\marauderWheel`; o grupo `mathId=1` aparece nos dois R3Ds. O corpo usa `LoadCarLibMat`; a roda usa `LoadImage2dLibMat`. A associação observada é de um grupo por recurso; o parser não prova todas as regras de seleção do renderer. |
| Recurso de destruição | `Data/Car/marauderCrush.r3d` — `be2abdc9f0efdb96e167dadca4a4fe1ceba5250b6eea69549d241a49fe9e049f`; textura `marauderCrush.dds` — `bb83fa915731eff3f464a64d495e4929d79ab0d760c45f61e918312cf49a9577` | R3D separado, grupo `mathId=1`; DDS 512×512 DXT1. Preservar ambos, fora do escopo de troca visual desta prova. |

O arquivo alternativo `Data/Car/marauder.txt` tem outros Z/Y (`-0.372`, `±0.768`), mas não é o argumento passado para o `LoadCar` do Marauder examinado. Para este caminho, o arquivo usado é `marauderWheel.txt`.

Os três R3Ds analisados declaram `version=0`, `leftCoordSys=false` e UV0. O `R3DMeshFile::LoadFromStream` lê esses campos, mas não interpreta nem valida a semântica de versão/coordenadas; não inferir handedness a partir da flag. As triplas dos mounts e os bounds sustentam, **para este veículo**, X longitudinal, Y lateral e Z vertical; a escala/unidade física não foi calibrada. Os UVs registrados são UV0 crus: carroceria U `[0.00701, 0.99868]`, V `[0.00137, 0.99669]`; roda U `[0.32985, 0.99758]`, V `[0.71125, 0.99505]`. Não houve renderização para provar origem V, winding ou orientação visual.

## Dependência da malha e invariantes de física

### Carroceria: `bodyAABB`

Para o Marauder, o código fixa `bodyAABB` explicitamente em min `(-1.55339, -0.793131, -0.438524)` e max `(1.79646, 0.768305, 0.847951)`. `LoadCar` só substitui esse AABB pelo AABB gráfico quando `length(aabb.GetSizes()) < 0.001`; o volume declarado é claramente não degenerado. Portanto o fallback visual não é tomado nesse cadastro. O AABB visual medido do R3D difere desses limites — especialmente max X `2.063797` contra `1.79646` —, evidência adicional de que o collider está descrito separadamente.

O código então aplica o **transform físico** `bodyScale=(0.95,1.1,1.0)` e `bodyOffset=(-0.05,0,-0.17)`, e `AddBBShape` converte o AABB resultante em dimensões half-extent e posição local. Pela fórmula de `AABB::Scale/Offset` e `Actor::AddBBShape`, o descritor esperado é dimensões `(1.59117875, 0.8587898, 0.6432375)` e centro local `(0.06545825, -0.0136543, 0.0347135)`. Esses valores são cálculos estáticos do caminho observado, não leitura de uma instância PhysX em execução.

O transform **visual** é outro: `bodyOffsetModel=(0,0,0)` e `bodyScaleModel=(1,1,0.95)`. Massa `2000` e `centerMassPos=(0.1,0,-0.75)` também são explícitos. Não derivar nem editar qualquer um deles a partir do GLB/R3D.

### Rodas: `wheelRadius`

O Marauder define `wheelRadius=0.42947042`, não zero. `AddWheel` calcula o meio-span X do AABB visual (`meshRadius`, aproximadamente `0.449579` pelo R3D medido), mas só o usa quando `wheelRadius == 0`; para este veículo, o valor de radius efetivo selecionado é o explícito `0.42947042`. A distância entre esses valores confirma que o radius não deve ser recalculado pelo adaptador.

As quatro posições vêm do arquivo ordenado acima. `wheelOffsetModel` é `(0.05,0,0)` para índices 0–1 e `(0,0,0)` para 2–3; `wheelScaleModel` permanece no default identidade, com espelhamento visual Y para `pos.y < 0`. O `NxWheelShapeDesc` recebe também `inverseWheelMass=0.1`, `suspensionTravel=0.30`, mola `140000`, amortecedor `1000`, `NX_WF_CLAMPED_FRICTION` e a rotação local fixa de 90° em X e Z. A pose/suspensão visual é sincronizada no código; não é armazenada como rig no R3D.

### Como provar invariância física

1. Fixar a cópia-base por hashes de `MR.exe`, `Rock3dGame.dll`, dependências, catálogo XML, `marauderWheel.txt`, fontes de referência e todos os recursos. O inventário atual tem os arquivos críticos, mas ainda não é hash completo de todo o pacote.
2. Fazer duas cópias independentes (sem hard links, junctions ou symlinks) do mesmo pacote em staging; comparar hash por caminho antes de qualquer execução. Os binários/configuração, `marauderWheel.txt`, `marauder.dds`, `marauderCrush.r3d/.dds` e demais dados não visuais devem ser idênticos.
3. Na cópia candidata futura, permitir diferença somente nos R3Ds visuais alvo autorizados. Recalcular hashes completos após a cópia e após a execução; bloquear qualquer diferença fora da allowlist e preservar logs fora da árvore do runtime.
4. Comparar o descritor efetivo da carroceria e cada roda no runtime-base e no candidato: AABB de origem, dimensões/centro do `NxBoxShapeDesc`, massa/COM, pontos de roda em ordem, radius, transform local, curso, mola, amortecedor e flags. Um observador/debugger somente-leitura é necessário para afirmar que os valores carregados coincidem; nenhuma interface de telemetria/debugger apropriada foi identificada nesta fase.
5. Se não for possível observar os descritores carregados sem instrumentar ou modificar o jogo, parar no resultado estático: os ramos/fallbacks indicam independência para o Marauder do fonte inspecionado, mas a física **efetiva no binário-alvo** não pode ser declarada comprovada sem relacionar o fonte ao binário e/ou observar os valores runtime.

## Plano de execução exclusiva, ainda não realizado

Staging planejado dentro deste repositório, sem criar cópia nesta fase:

```text
references/motor-rock/staging/p3c-<run-id>/
  baseline/runtime/   # cópia integral e independente do pacote extraído
  candidate/runtime/  # segunda cópia; somente R3Ds visuais autorizados poderão diferir
  evidence/           # manifests pré/pós, stdout, hashes e capturas
```

Antes de uma futura execução, confirmar a versão/proveniência do pacote e os caminhos de persistência de usuário/saves. Criar cópias completas sem linkagem ao original; guardar manifesto de hash para cada arquivo e verificar igualdade baseline↔candidate. Executar baseline e candidate **sequencialmente**, um processo por vez, sempre com o executável localizado dentro da cópia de staging e cwd dessa cópia. Se outra instância do Motor Rock estiver ativa ou o processo não puder ser identificado pelo caminho do executável, aguardar/abortar; não encerrar processos alheios. Não usar launcher/updater e não direcionar escrita para a instalação fonte. Se saves/configuração escaparem do staging ou não puderem ser isolados, não executar.

Depois de uma futura execução autorizada, os únicos caminhos de runtime previstos para eventual substituição são `Data/Car/marauder.r3d` e `Data/Car/marauderWheel.r3d`; o segundo recurso compartilhado atende as quatro rodas. `marauderCrush.r3d`, DDS, arquivo de posições, cadastro, tuning, XML e DLLs ficam imutáveis. Esta lista é um plano, não uma autorização para gravar ou executar agora.

## Bloqueios observados e próximo gate

- O pacote extraído contém executável e DLLs e foi hasheado, mas sua versão não foi relacionada ao commit fonte `13785ec…`; não assumir que os valores do fonte são os do binário.
- Os R3Ds reais usam versão 0 e `mathId=1` em corpo e roda. A saída experimental P3B atual usa versão 1 e `mathId=2` nas rodas. **Não instalar nem copiar essa saída para o Marauder.** Antes de qualquer candidato, adaptar explicitamente esses campos e associar a textura/atlas real; a semântica de `leftCoordSys`, winding e UV no renderer ainda precisa de prova.
- A inspeção do R3D original foi feita pelo harness compilado do parser C++ original, não pelo executável do jogo. Não houve criação de cópia runtime, instalação de modelo, execução de Motor Rock ou teste de garagem/corrida.
- O relatório estático tem hashes de itens relevantes, não o inventário/hash integral que será exigido do pacote antes/depois.
- Ainda falta definir um meio de ler os descritores PhysX efetivamente carregados sem alterar o binário/código.

Próximo gate: resolver proveniência do runtime e leitura não invasiva da física; então, mediante autorização separada, preparar duas cópias isoladas e executar o plano serial com allowlist de hashes. Até validação no jogo/runtime exato e evidência de não mutação, **P3 permanece pendente**.
