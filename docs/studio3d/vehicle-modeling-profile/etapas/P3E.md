# P3E — Plano do primeiro teste visual controlado do Marauder

**Checkpoint Normandy:** `b03e137` (`docs(studio3d): checkpoint P3D proveniencia Motor Rock`)
**Base documental:** P3A–P3D e o inventário P3C já registrado; esta etapa não repete a inspeção do fonte/asset.
**Alvo:** `marauder`, usando os recursos originais como entrada para uma conversão de controle.
**Estado:** plano executável; conversão, staging e execução ainda não realizados.
**P3:** permanece **pendente**.

## Objetivo e limite desta etapa

Preparar a primeira comparação visual controlada do Marauder com uma conversão de controle dos R3Ds originais. A conversão não deve introduzir uma geometria nova: ela mede se o caminho de conversão consegue preservar os recursos reais e gerar arquivos aceitos pelo leitor do R3D antes de qualquer candidato visual editado.

O resultado do P3B é apenas um fixture geométrico sintético e **não pode ser entrada, substituto nem evidência final deste controle**. Os únicos inputs válidos são `marauder.r3d` e `marauderWheel.r3d` originais identificados por hash no baseline P3C. Não usar o R3D de destruição (`marauderCrush.r3d`) como alvo desta comparação.

Este documento não autoriza conversão, criação de diretórios/cópias, alteração de assets, instalação, execução do jogo ou observação de gameplay. Essas ações permanecem para uma fase posterior, com autorização específica. Não haverá alterações no Motor Rock, física, gameplay, cadastro, outras worktrees ou runtime-base.

## Baseline de entrada já documentado

Referência: [`asset-baseline.json`](../../../../references/motor-rock/staging/p3c-preflight/asset-baseline-14ccb25.json), leitor original exercitado no harness P3B e leitura estática descrita em P3C/P3D.

| Recurso | SHA-256 de origem | Header e grupo | Geometria/UV de referência |
|---|---|---|---|
| `Data/Car/marauder.r3d` | `a1f3648c2c8c2595e394df58770c42f35a04b97c5d003cda093849f25d052708` | `version=0`, `leftCoordSys=false`, UV0 presente; um grupo `mathId=1`, faces `0..4565` | 6.652 vértices, 4.566 faces; bounds X `[-1.55881298, 2.063797]`, Y `[-0.781968534, 0.836399436]`, Z `[-0.599422455, 0.912135959]`; UV0 U `[0.00701046828, 0.998678386]`, V `[0.00137245655, 0.996694505]` |
| `Data/Car/marauderWheel.r3d` | `916b239a07f6e6ee031ebcb697f0d676a37e6a38dbc9219a0e31ec76500471c9` | `version=0`, `leftCoordSys=false`, UV0 presente; um grupo `mathId=1`, faces `0..783` | 1.414 vértices, 784 faces; bounds X `[-0.449092895, 0.450065017]`, Y `[-0.275596857, 0.274825215]`, Z `[-0.449649274, 0.449649155]`; UV0 U `[0.329851031, 0.997578263]`, V `[0.711245775, 0.995049596]` |

Material externo associado no caminho observado: `Car\\marauder` e `Car\\marauderWheel` usam `Data/Car/marauder.dds` (SHA-256 `9e6bb9c0c0829a02fc1cd3d18c43188944cc10555fb813c3c9b5c19d85837253`, DDS 1024×1024 DXT3). O R3D guarda o grupo `mathId`, não um nome PBR ou caminho de textura. `mathId=1` só é aceito neste plano porque é o mapeamento observado nos dois R3Ds e nas bibliotecas/código deste Marauder; não generalizar para outros veículos.

As posições mecânicas de roda seguem externas ao mesh e permanecem intocadas: `marauderWheel.txt`, hash `f0dcd12f14a8d893e14e35e9bb2f5b899a3d252db4cdf144c05029456c24ec6d`, contém os quatro mounts na ordem existente. Coordenadas dos recursos originais devem ser preservadas, sem conversão de eixo, escala, normalização, centragem, espelhamento ou recálculo de pivô nesta conversão de controle. Isso verifica round-trip, não resolve handedness/unidade do renderer.

Os valores são baseline estático do pacote extraído documentado. O vínculo desse pacote com uma instalação/release do Motor Rock ou com o commit de fonte consultado não está comprovado (P3D); não apresentar o baseline como prova de runtime instalado.

## Procedimento proposto

### Gate 0 — autorização e fixação das entradas

1. Obter autorização explícita para uma futura conversão em staging e para a execução visual, separadamente desta aprovação documental. Confirmar alvo e pacote exato; não reutilizar os caminhos de uma instalação ou worktree como destino.
2. Recalcular SHA-256 e tamanho dos dois R3Ds, DDS, `marauderWheel.txt`, `marauderCrush.r3d/.dds`, executável, DLLs e demais arquivos do pacote. Comparar os arquivos já inventariados com os hashes registrados; diferença ou origem indisponível interrompe o teste e exige novo baseline aprovado.
3. Validar os dados de origem novamente com o leitor original em modo offline. Registrar ferramenta, versão/fontes, comando, stdout/erro, hash do leitor/harness e resultado por arquivo. Essa leitura não é validação do loader/renderizador do jogo.
4. Congelar a tabela de recursos e a allowlist. Para este primeiro controle, só os dois R3Ds de renderização poderão diferir na cópia candidata. A geometria exportada continuará sendo a geometria original; não importar o fixture P3B nem um GLB sintético.

### Gate 1 — conversão de controle offline

1. Executar o conversor futuro apenas sobre cópias temporárias dos R3Ds de origem; não gravar no pacote fonte, no repositório de assets do usuário ou no runtime-base.
2. Produzir os dois nomes consumidos pelo Marauder: `Data/Car/marauder.r3d` (carroceria) e `Data/Car/marauderWheel.r3d` (uma malha local compartilhada pelas quatro rodas). Não criar quatro R3Ds de roda nem mover os mounts para dentro do mesh.
3. Serializar explicitamente `version=0`, `leftCoordSys=false`, UV0 presente e exatamente um grupo cobrindo todas as faces com `mathId=1`. O campo `leftCoordSys=false` será preservado como dado de origem; não será interpretado como prova de handedness.
4. Preservar índices/ordem de faces, componentes de posição e normais, UV0 e bounds. Se o conversor precisar de mudança de topologia, seam duplicado, alteração de winding, conversão de coordenadas ou UV, rejeitar o controle e registrar o bloqueio em vez de ajustar tolerâncias informalmente.
5. Não converter nem regravar DDS, bibliotecas de material, catálogo, `marauderWheel.txt`, `marauderCrush` ou qualquer valor mecânico. A associação de material continua sendo a do recurso original; confirmar que a cópia candidata aponta para os mesmos arquivos e hashes.

### Gate 2 — validação offline dos resultados

Abrir cada saída com o leitor original/harness e gerar um relatório legível por máquina e revisão humana. Comparar saída com a entrada correspondente e registrar ambos os hashes. Critérios obrigatórios:

- header exatamente `version=0`, `leftCoordSys=false`, UV0 presente;
- exatamente um grupo `mathId=1`, `sFace=0`, `faceCnt` igual ao número de faces;
- contagens de vértices/faces idênticas às entradas; todos os índices válidos e a ordem de faces/winding preservada;
- posições, normais e UV0 comparados atributo a atributo com tolerância absoluta máxima `1e-6` (unidades do arquivo), sem NaN/Inf; bounds recalculados dentro da mesma tolerância;
- nenhum atributo UV omitido, preenchido artificialmente, reescalado ou reorientado;
- hashes SHA-256 de DDS, arquivos de material, `marauderWheel.txt`, cadastro, XML, executável/DLL e arquivos não allowlisted permanecem idênticos;
- manifest registra entrada/saída, tamanho, hashes, parser/conversor e versões, contagens, bounds, UV, grupos, tolerâncias, associação material/textura, perdas e cada verificação.

Hash de saída não precisa ser igual ao hash do original: serialização pode produzir bytes diferentes. A aprovação depende da igualdade semântica nos critérios acima e do registro explícito dos hashes resultantes. Uma diferença geométrica acima da tolerância, ausência de dados, grupo/material ambíguo ou reader que não chega ao EOF bloqueia a execução visual.

### Gate 3 — staging externo e duas cópias independentes

Staging planejado fora do repositório, em volume D:, por exemplo:

```text
D:\Normandy-Staging\P3E-<run-id>\
  baseline\runtime\   # cópia integral do pacote sem mutações
  candidate\runtime\  # segunda cópia integral; somente os dois R3Ds da allowlist diferem
  evidence\            # inventários, hashes, relatórios, logs e capturas
```

Antes de criar qualquer cópia:

1. Medir o tamanho total do pacote-fonte exato e estimar espaço de staging como `2 × tamanho do pacote + evidências + margem operacional aprovada`; verificar espaço livre de D: imediatamente antes da cópia. A consulta feita ao preparar este documento registrou `76.522.344.448` bytes livres em D: (aprox. 71,3 GiB), mas esse valor é apenas uma fotografia e **não comprova suficiência** porque o tamanho integral do pacote ainda não foi medido.
2. Se faltar espaço, o pacote mudar durante a medição, ou não houver folga para execução/logs, parar. Não mover o staging para dentro do repositório nem apagar dados para liberar espaço.
3. Fazer cópias físicas integrais, sem hard links, junctions, symlinks, deduplicação intencional ou compartilhamento de diretórios graváveis. Registrar origem/destino e comparar hashes por caminho: baseline deve corresponder integralmente à origem; candidate deve corresponder, exceto pelos dois R3Ds permitidos.
4. Identificar configuração e saves por evidência antes de execução: inspecionar caminhos de configuração do pacote e do usuário, argumentos/launcher, diretório de trabalho, `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%`, Documentos e chaves/valores de Registro relevantes. Verificar se o jogo grava fora do diretório da cópia. Não copiar, apagar, restaurar, redirecionar ou alterar saves/registro sem escopo e autorização próprios.
5. Exigir isolamento demonstrável de saves/configuração entre baseline e candidate e da instalação fonte. Se o runtime compartilhar save/config por perfil global, Steam/launcher, registro ou caminho não controlável e não houver isolamento seguro aprovado, **não executar**. Não presumir que `cwd` diferente isola persistência.
6. Após cópia, refazer inventários completos e comparar. Guardar evidência fora das árvores `runtime`; não iniciar processos como parte da criação ou verificação de hashes.

### Gate 4 — comparação visual exclusiva (fase futura autorizada)

1. Antes de cada execução, confirmar que não há outra instância Motor Rock ativa. Se houver, aguardar; não encerrar processos alheios. Iniciar somente o executável identificado dentro da cópia selecionada, com cwd apontando para essa cópia, sem launcher/updater.
2. Executar baseline e candidate **em sequência, nunca simultaneamente**. Encerrar e confirmar o processo da primeira cópia antes de iniciar a segunda. Validar o caminho real do processo; se não puder ser identificado inequivocamente como a cópia selecionada, abortar.
3. Usar o mesmo veículo/cenário/opções/câmera/resolução e procedimento observável em ambas. Capturar garagem/preview do Marauder e registrar timestamp, executável, hashes pré/pós e cópia em uso. Não iniciar corrida, alterar ajustes, selecionar outros veículos ou testar física/gameplay.
4. O controle deve renderizar o mesmo conteúdo visual que a baseline dentro das limitações de captura e renderer. Investigar qualquer diferença de carregamento, material, textura, orientação, clipping ou iluminação antes de aceitar o pipeline. Captura prova somente o preview naquele runtime/cenário, não equivalência visual ampla ou física.
5. Após cada execução, comparar hashes completos: baseline permanece integralmente igual à origem; candidate difere apenas nos dois R3Ds permitidos. Mudanças em saves/config fora do staging, arquivos físicos/gameplay, registro não autorizado ou qualquer caminho desconhecido invalidam o run e exigem parada e preservação das evidências, sem limpeza destrutiva.

## Aprovação do controle

O P3E só pode registrar **controle visual aprovado** quando todos os itens forem comprovados e anexados ao run:

- [ ] pacote e runtime-alvo identificados; hashes completos reproduzíveis antes/depois;
- [ ] conversão feita a partir dos R3Ds originais, sem uso do fixture P3B;
- [ ] `version=0`, `mathId=1`, UV0 e demais invariantes de header/grupo validados pelo leitor original para carroceria e roda;
- [ ] geometria, índices/winding, normais, UV e bounds preservados dentro das tolerâncias definidas;
- [ ] associação material/atlas confirmada pelo recurso real, com DDS e bibliotecas inalterados;
- [ ] coordenadas originais preservadas; nenhuma convenção de eixo/unidade/handedness foi presumida;
- [ ] duas cópias independentes em D: verificadas por inventário/hash, com espaço suficiente e saves/config isolados;
- [ ] execuções de garagem autorizadas, sequenciais e exclusivas, com capturas comparáveis;
- [ ] hash/diff pós-execução confirma que só os dois R3Ds da candidate diferem e nenhum dado de física/gameplay foi alterado;
- [ ] bloqueios e limitações do que a captura comprova continuam explícitos.

Falha ou evidência ausente em qualquer item significa **reprovado/bloqueado**, não aprovação parcial do teste. Mesmo aprovado, este controle verifica o pipeline com geometria original; não aprova uma malha nova, conversão GLB→R3D de um modelo autoral, runtime diferente, corrida, física ou gameplay. Um candidato visual editado exige etapa e autorização próprias.

## Bloqueios restantes

- Nenhuma conversão de controle foi implementada nem executada; os resultados P3B são sintéticos e excluídos como substituto.
- A saída experimental P3B tinha `version=1` e rodas com `mathId=2`; não pode ser instalada ou considerada candidata. O adaptador ainda precisa aceitar explicitamente o header/grupo do Marauder real.
- O inventário P3C não cobre o pacote integral; tamanho total, espaço suficiente para duas cópias e igualdade completa ainda precisam ser medidos no run autorizado.
- O pacote extraído não foi relacionado ao commit de fonte/runtime de uma instalação; PDBs correspondentes e observação somente-leitura dos descritores efetivamente carregados continuam indisponíveis (P3D).
- A associação estática de material/textura está documentada, mas carregamento visual e semântica de UV/origem V não foram validados no renderizador do runtime-alvo.
- Coordenadas dos R3Ds originais podem ser preservadas para controle, mas unidade, handedness e orientação visual no renderer não foram estabelecidos por isso.
- Caminhos efetivos de saves/configuração e isolamento entre cópias ainda precisam ser verificados. Execução fica bloqueada se persistência escapar do staging.
- Execução de jogo, criação das cópias e conversão requerem autorização específica futura; o plano não implica autorização.

**Conclusão documental:** este P3E define uma sequência e gates para o primeiro controle visual sem criar staging ou executar o jogo. P3 continua **pendente** até implementação, evidência offline, cópias isoladas autorizadas e comparação de runtime aprovadas nos limites acima.
