# Normandy Desktop — Mobile Bridge (Roadmap 1/8)

> Documento específico desta feature. Registra a auditoria da base, decisões e evidências das etapas do Mobile Bridge. O gateway de pareamento está implementado nesta worktree; envio de mensagens e projeção de projetos/sessões continuam fora do escopo entregue.

## Baseline auditada

- **Branch:** `feature/mobile-bridge`
- **Commit-base:** `067fecc9c8909002e42a1e52ff9484958c73043f` (`Merge branch 'dev/3d'`), o mesmo HEAD observado na `main` local ao iniciar esta tarefa.
- **Origem:** estado versionado de `main`; nenhum delta local da `main` nem conteúdo de outra branch/worktree foi incorporado.
- **Worktree:** `C:\Users\Sille\Desktop\Projetos\Normandy-Mobile-Bridge`.
- **Estado atual:** Etapas 1–3 implementadas em worktree; validação do Mobile Bridge ainda em andamento. Nenhuma mudança foi incorporada à `main`.

## Resultado da auditoria

### Chat e transporte OpenCode

- `src/components/ChatPanel.tsx` é a interface do compositor e chama `onSend`; mantém rascunho e anexos por contexto/sessão, valida limites e evita limpeza antes do aceite.
- `src/App.tsx::sendMessage` é o orquestrador atual de envio: valida seleção/modelo/anexos, captura o contexto do workspace, adquire gate de envio, cria `OperationId`, coordena a operação e só reconhece submissão após confirmação. O limite de envio é global à janela.
- `src/services/opencode.ts` usa comandos Tauri `invoke`; o frontend não acessa HTTP OpenCode diretamente. `src-tauri/src/lib.rs` registra os comandos permitidos em `generate_handler!`.
- Rust inicia o executável OpenCode como processo filho e o vincula ao Job Object. `ManagedOpenCode::start` solicita bind em `127.0.0.1`, aceita porta dinâmica, cria Basic Auth aleatório de 256 bits e mantém credenciais em memória nativa. O cliente local passa por validação de URL, autenticação, proxy desligado e redirects bloqueados. A comunicação atual é HTTP sem TLS.
- `src-tauri/src/lib.rs` encaminha mensagem ao contrato OpenCode existente e mantém watchers SSE por sessão; eventos são convertidos e emitidos à janela Tauri. O transporte de eventos hoje não é uma API de rede para clientes remotos.

### Projetos, abas e sessões

- `src/services/project-registry.ts` valida um snapshot de catálogo nativo e oferece operações de listar, registrar, abrir, selecionar, fechar, reassociar e gravar a sessão selecionada.
- `src-tauri/src/project_registry.rs` mantém `ProjectId`, `WorktreeId`, diretórios, identidade Git, abas abertas/selecionadas e `selectedSessionId` por worktree; valida e persiste o catálogo local. O fechamento de aba não é exclusão de projeto.
- `src/App.tsx` grava a sessão visível antes da troca de projeto e bloqueia troca durante execução ativa. `workspace-state.ts` isola estado transitório por instância + projeto + worktree + sessão; mensagens, rascunho, modelo, atividades e operações ficam em memória.
- A listagem/seleção real de sessões usa os serviços existentes de OpenCode e a pasta/worktree de contexto. A interface remota não deve receber caminhos absolutos ou permissões de acesso ao catálogo em nível de arquivo sem necessidade.

### Limites arquiteturais relevantes

- Não há servidor HTTP de produto para dispositivos móveis no Tauri; o frontend Vite também está vinculado a `127.0.0.1` em desenvolvimento.
- Expor diretamente a porta do OpenCode à rede contrariaria o isolamento atual e exporia um contrato administrativo amplo. O Mobile Bridge deve ser um gateway nativo próprio, com API pequena e allowlist, e continuar falando com OpenCode por loopback/autenticação nativa.
- O fluxo de envio tem responsabilidades relevantes no frontend (`sendMessage`) além do POST ao OpenCode. Uma entrada remota não pode criar um segundo caminho que ignore seleção explícita de modelo, operação global, confirmação, correlação de eventos ou proteção contra replay.
- O watcher SSE existente está associado a processos/sessões nativos e eventos Tauri. Reutilização ou projeção para clientes móveis precisa limitar sessões inscritas, tamanho/tempo de retenção e correlação pelo ID real da sessão/operação.

## Objetivo e limites do Mobile Bridge

Permitir que um telefone na mesma rede local pareie com a Normandy Desktop, escolha projeto/aba, worktree e sessão autorizados, e envie texto para a sessão OpenCode selecionada. A resposta/estado poderá ser acompanhado por mecanismo autenticado e limitado, após definição de contrato.

Escopo inicial planejado: **texto**, seleção explícita de contexto e monitoramento essencial da submissão. Anexos, aprovação de permissões OpenCode, edição de arquivos, shell, criação/exclusão de projetos, administração de credenciais/provedores e acesso geral ao OpenCode ficam fora do MVP, a menos que uma etapa futura seja aprovada com requisitos próprios.

## Princípios de segurança e decisões pendentes

1. **Não mudar o bind do OpenCode:** permanece em loopback. O gateway é uma superfície separada, com rotas mínimas e dados minimizados.
2. **Autorização por dispositivo e contexto:** pareamento explícito, token por dispositivo revogável e escopo de capacidades. QR deve carregar apenas bootstrap temporário; nunca senha OpenCode, API key ou token de longa duração.
3. **TLS na LAN é gate de arquitetura:** HTTP com bearer token em Wi-Fi permite observação/replay por participantes da rede. Antes de abrir listener LAN, escolher e testar estratégia HTTPS compatível com navegador móvel (confiança/certificado, pinning ou alternativa segura). Um certificado autoassinado não deve ser considerado confiável só porque sua impressão digital aparece no QR. Se não houver solução verificável sem UX insegura, manter a feature bloqueada até decisão.
4. **Bind e firewall explícitos:** listener desligado por padrão, ativado pelo usuário, restrito à interface/rede local escolhida, desligado ao parar o bridge/encerrar o app e sem regra ampla de firewall silenciosa. Validar mudança de rede, IP e interfaces IPv4/IPv6.
5. **Sem autoridade implícita pelo telefone:** seleção/escopo não concede permissões de ferramentas OpenCode. Aprovações sensíveis continuam no fluxo de autorização existente e não são aprovadas automaticamente pelo bridge.
6. **Baixo consumo de RAM:** bridge sob demanda e único dentro do processo Normandy; servir cliente estático sem Node/Vite auxiliar; sem banco/histórico paralelo; buffers e payloads limitados; atualizações pausadas quando o telefone estiver desconectado/inativo; observar RAM/CPU com desktop e bridge ocioso e durante envio. Os limites numéricos serão definidos na Etapa 2 com baseline mensurável da máquina de referência.
7. **Sem duplicação de inferência ou modelo:** a submissão usa a instância, sessão e seleção explícita existentes no Desktop/OpenCode. Não há inferência local no telefone nem fallback de modelo.

## Roadmap de 8 etapas

### 1. Auditoria e planejamento — concluída nesta etapa

- Criar worktree independente baseada somente no HEAD versionado da `main` local.
- Mapear chat/envio, projetos/abas, worktrees, sessões, gateway nativo existente, autenticação e eventos.
- Documentar limites, ameaças e gates de TLS/LAN/RAM.
- **Aceite:** branch isolada em `067fecc`; este roadmap contém exatamente oito etapas e não há código funcional do Mobile Bridge.

### 2. Contrato, ameaça e orçamento de recursos — concluída (gateway LAN bloqueado pelo gate TLS)

#### Decisões e contrato para a implementação futura

- O bridge permanece desligado por padrão e não cria listener LAN nesta etapa. O serviço só poderá iniciar após ação explícita do usuário; parar o bridge e encerrar a Normandy devem fechar listener, conexões e tarefas.
- O transporte remoto exigirá HTTPS com confiança verificável pelo cliente móvel. HTTP com bearer token, certificado autoassinado cuja impressão digital apenas apareça no QR, e aceitar aviso de certificado do navegador são rejeitados. A estratégia ainda não está resolvida; portanto, nenhum bind não-loopback está autorizado.
- A API futura será versionada em `/v1`, allowlist fechada, JSON limitado e sem proxy genérico. Toda rota, inclusive health, requer autenticação. Respostas não incluem caminhos absolutos, credenciais OpenCode, URL/porta do OpenCode, configuração de provedor nem dados além do necessário.
- Pareamento futuro: bootstrap aleatório, de uso único, válido por no máximo 60 segundos, consumido após confirmação explícita no Desktop e transportado somente por HTTPS. O QR não contém token de longa duração nem credenciais OpenCode. Emitir token por dispositivo com ao menos 256 bits aleatórios; autenticar cada requisição com `Authorization: Bearer`; nunca aceitar token em URL, query string ou log. Revogar um dispositivo invalida seu token imediatamente. Persistência de tokens depende de armazenamento protegido pelo Windows (DPAPI/Credential Manager), não de arquivo plaintext ou storage web.
- Proteções web futuras: validar `Origin` contra origem exata servida pelo bridge; CORS sem wildcard; rejeitar origem ausente/incompatível para operações de navegador; sem mutações via GET; tokens fora de cookies, com política explícita contra CSRF. Origem não substitui autenticação nem TLS.
- Rotas planejadas: `GET /v1/health` (status mínimo); `POST /v1/pair/bootstrap` (consumo do bootstrap, com confirmação local); `DELETE /v1/devices/{deviceId}` (revogação local autenticada); `GET /v1/catalog` (IDs opacos e rótulos minimizados); `GET /v1/operations/{operationId}` (status observável, sem raciocínio privado). Catálogo e operações só entram em etapas posteriores, após validação de autorização/contexto.
- **Não existe rota de submissão nesta etapa.** Um futuro `POST /v1/messages` requer aprovação própria, integração ao coordenador/gate de envio do Desktop e seleção explícita; não pode chamar OpenCode por um segundo caminho. Cancelamento, anexos, permissões, shell e edição remota permanecem fora do contrato atual.

#### Ameaças e limites mínimos

- Atacantes considerados: outro participante da LAN, página web maliciosa acessada no telefone, tentativa de força bruta/replay, cliente autenticado revogado, payload malformado e mudança de interface/rede durante execução.
- Defesa: TLS autenticado pelo cliente antes de qualquer segredo trafegar; token aleatório por dispositivo e revogável; bootstrap de uso único/curta duração; comparação constante de token quando aplicável; limites de taxa e tamanho; validação de método, caminho, conteúdo e origem; respostas sem detalhes internos; timeouts; conexão e buffers limitados; encerramento ao parar/mudar rede.
- Limites iniciais para validação (ajustáveis somente com medições): 2 dispositivos autenticados; 4 conexões simultâneas; corpo JSON de até 16 KiB; até 60 requisições/minuto por dispositivo e 5 falhas de autenticação/minuto por origem, com bloqueio temporário progressivo; respostas JSON/API até 32 KiB; página HTML embutida `/pair` até 48 KiB (separada, estática e sem conteúdo de usuário; a nova UI mediu 37.484 bytes). Sem fila persistente, histórico duplicado, polling interno contínuo ou stream sem assinante. Erros de autenticação não revelam se o dispositivo existe.
- Política de rede futura: bind apenas em interface privada explicitamente selecionada e disponível; recusar loopback como substituto para acesso móvel e recusar endereço público, interface não confiável e mudança de rede não revalidada. Sem regra de firewall silenciosa/ampla. IPv4/IPv6, perfil Público/Privado do Windows e firewall precisam ser validados antes de habilitar LAN.
- Risco residual atual: sem TLS de confiança móvel não há confidencialidade/integridade adequada contra observadores da LAN; por isso o gateway não pode aceitar conexão remota nesta etapa. Autenticação não compensa esse risco.

#### Orçamento e baseline observada

- Referência anterior nesta máquina, obtida em três amostras de um processo Normandy já em execução e sem bridge: working set **56,1–56,5 MiB** e memória privada **13,9–14,4 MiB**. As leituras são pontuais; a medição da instância Tauri desta worktree aparece abaixo.
- Meta inicial para implementação futura, medida como delta sobre a mesma Normandy sem bridge: bridge ocioso **≤ 8 MiB working set**, até 2 dispositivos conectados e sem atividade; uso de request limitado **≤ 16 MiB working set adicional** sobre idle. Sem processo Node/Vite, banco ou thread de polling dedicada. CPU ociosa alvo: sem atividade mensurável sustentada após janela de estabilização; confirmar em teste nativo com duração registrada.
- Na Normandy/Tauri em execução, sem bridge: baseline observada de working set **40,75 MiB** e memória privada **6,00 MiB**. Com o gateway local ativo, ocioso, em cinco amostras ao longo de 5 s: pico observado de **+368 KiB working set** e **+64 KiB memória privada**. Uma amostra curta do processo da aplicação, sujeita à variação normal do WebView/runtime; não é medição de pico de tráfego.
- No teste isolado Rust, ocioso por 2 s, delta observado de working set **+36 KiB** e memória privada **+56 KiB**. CPU não foi quantificada. O listener LAN continua bloqueado até existir HTTPS confiável; Tailscale Serve não foi ativado.

#### Tailscale Serve — teste temporário concluído; rota desligada

- Verificação inicial de 2026-11-21: Tailscale CLI **1.104.7** encontrado em `C:\Program Files\Tailscale\tailscale.exe`; serviço `Tailscale` estava `Running` com início `Auto`. Naquela amostra, o estado era `NeedsLogin` e não havia peers móveis reportados.
- Reteste mais recente, após a conexão ser confirmada pelo usuário: `tailscale status --json` retornou `Running`; o nome local `Leoker` corresponde a `100.73.36.97`; o peer `moto-g04`/`100.74.137.80` está online. `tailscale ip -4` corresponde ao endereço informado, `tailscale ping --c=1 --timeout=5s --until-direct=false 100.74.137.80` teve exit code 0, e `tailscale dns query --json` para o MagicDNS do peer retornou o IP esperado. `Active=false` no snapshot indica apenas ausência de tráfego recente, não invalida o ping bem-sucedido. Não foi necessário autenticar novamente nem consultar/varrer a LAN.
- Em uma amostra dos processos `tailscaled.exe`/`tailscale-ipn.exe`: working set agregado **~78 MiB** e memória privada **~186,8 MiB**. É o uso atual observado do cliente Tailscale (3 processos), não um delta antes/depois da instalação; a Normandy não controla nem inclui essa memória no orçamento do gateway.
- PC↔celular e resolução MagicDNS foram validados pela CLI local conforme o reteste acima. O usuário informa que **HTTPS Certificates** está habilitado; antes do teste temporário, o certificado servido ainda não havia sido verificado. Não acessei o painel administrativo.
- Fragmento Grant compatível com a restrição informada pelo usuário (referência, não cópia auditada da policy vigente; mesclar à lista `grants`, sem substituir o arquivo):

  ```json
  {
    "grants": [
      {
        "src": ["100.74.137.80"],
        "dst": ["100.73.36.97"],
        "ip": ["tcp:443"]
      }
    ]
  }
  ```

  Os seletores por Tailscale IP identificam os dispositivos donos dos IPs; se o celular for removido/recriado no tailnet, verificar e atualizar o IP de origem. O fragmento não prova ausência de conflitos: Grants/ACLs amplos já existentes são aditivos e podem continuar permitindo outros dispositivos. O status local não expõe a policy; antes de aprovar, revisar a policy atual e adicionar teste de política que aceite `100.74.137.80 → 100.73.36.97:443` e negue a mesma porta para outro peer conhecido. Não criar/substituir ACLs nem mudar a política sem autorização.
- Teste temporário autorizado em 2026-11-21: antes de ativar, Serve não tinha endpoint configurado e a porta 443 não tinha listener; gateway foi iniciado na porta loopback `53093`. `tailscale serve --bg --https=443 http://127.0.0.1:53093` encaminhou ao loopback; sem token, o PC recebeu HTTP `401`, `WWW-Authenticate: Bearer`, corpo de 0 bytes e `curl` validou o certificado TLS (`ssl_verify_result=0`). O usuário confirmou no navegador do `moto-g04` HTTPS válido e HTTP 401. Nenhum bearer token foi exibido/transferido e nenhum prompt foi enviado.
- Limpeza confirmada: `tailscale serve --bg --https=443 off` retornou exit 0; `tailscale serve status --json` não mostra endpoint, o listener `127.0.0.1:53093` foi fechado e a Normandy Tauri de teste foi encerrada. `serve get-config --all` não é usado como evidência de rotas Serve (consulta configuração de Tailscale Services). Não foi usado Funnel nem `serve reset`.
- O teste confirma que o celular autorizado alcança a rota e que TLS/autenticação negativa funcionam; não confirma por si só a exclusividade da policy ACL, pois não testamos um segundo peer nem lemos a policy administrativa. O usuário informa que a policy foi revisada e restringe ao `moto-g04`; o estado local não expõe Grants/ACLs para auditoria independente. O teste autenticado de sucesso também permanece pendente, pois o fluxo de pareamento não entrega token ao celular.
- Implicação do certificado: Serve pode emitir/reutilizar certificado público para o MagicDNS FQDN; o hostname e domínio do tailnet são pesquisáveis em Certificate Transparency e esses registros não são apagados ao parar Serve. Nenhuma configuração HTTPS/ACL administrativa foi alterada nesta tarefa; a emissão pode ser gerida pelo Tailscale ao servir.
- Limites/gates remanescentes: a conectividade e HTTPS foram testadas com o celular identificado pelo usuário, mas não foi feito teste negativo de um segundo peer nem leitura independente da policy administrativa. O teste confirma que esse celular alcança o gateway; a exclusividade depende da policy revisada pelo usuário e não foi provada pelo teste. A rota em `--bg` pode persistir no daemon após crash e requer reconciliação antes de integração permanente. Não confiar na ACL como substituto do bearer token do gateway.
- Referências oficiais: [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve), [HTTPS/certificados](https://tailscale.com/kb/1153/enabling-https) e [ACLs](https://tailscale.com/docs/features/access-control/acls).

- **Gate:** não começar listener LAN sem estratégia TLS e critérios de segurança/RAM aprovados. A seleção para manter o gate foi confirmada pelo usuário nesta etapa.

### 3. Serviço nativo do Bridge, ciclo de vida e pareamento — implementação e validação final concluídas nesta worktree

- Implementar servidor leve sob demanda em Rust/Tauri, independente da porta OpenCode; iniciar/parar pelo controle explícito do usuário e encerrar corretamente listeners/tarefas.
- Implementar bootstrap QR de uso único e curta duração, autenticação de dispositivo revogável e proteção contra força bruta/replay; segredo persistente, se necessário, via armazenamento seguro Windows.
- Restringir interface/rede, validar origem/requisição, payload, timeout e taxa; nenhuma credencial sensível nos logs.
- **Aceite:** testes nativos de bind não-loopback somente no modo habilitado, autenticação, expiração/revogação, desligamento e rejeições; nenhum acesso direto do telefone à porta OpenCode.
- **Implementado nesta worktree:** listener do gateway restrito a `127.0.0.1`; HTML móvel embutido; QR com bootstrap one-use; TLS público do MagicDNS via Tailscale Serve somente após ação explícita; preflight HTTPS de `/pair` com validação de certificado, tipo e tamanho; tokens bearer por dispositivo mantidos em memória, expiração/revogação, limites e rotas sem submissão de prompts.
- **Validação final real:** após QR renovado, a página móvel autenticou pelo HTTPS do Tailscale. O usuário confirmou que a Normandy reconheceu o pareamento e removeu o QR. Durante o teste, a rota Serve apontou para um listener loopback pertencente ao processo `normandy-desktop.exe` desta worktree; UI Tauri e estado Rust estavam no mesmo PID. `/pair` respondeu HTTP 200 com certificado validado. O Tailscale Serve foi desligado pelo ciclo de vida do gateway e `tailscale serve status --json` retornou `{}`.
- **Renovação após expiração:** o QR expirado foi removido automaticamente; o botão inicialmente falhava porque a resposta IPC usava `qrDataUrl`/`expiresAtUnixMs` em vez de `pairingQrDataUrl`/`pairingExpiresAtUnixMs`. Corrigido o contrato nativo da renovação e adicionados testes de serialização Rust e serviço TypeScript; o reteste após recompilar gerou novo QR válido.
- **Testes direcionados mais recentes:** 7 testes Rust e 12 testes frontend passaram; Rust inclui testes de serialização do contrato IPC e de envio desativado. `cargo test` e `cargo build` exigiram override local `TAURI_CONFIG` com recursos vazios porque `../.opencode-v2.2.5/opencode.exe` não existe nesta cópia; o override não foi persistido.
- **Ajustes de UX após teste móvel:** modal renderizado em portal para ficar acima do cabeçalho; o evento nativo atualiza o estado de pareamento e remove o QR sem polling; a ação de renovar consulta o status e agora recebe o contrato IPC esperado. A remoção automática do QR após autenticação já havia sido confirmada pelo usuário; esta execução concentrou-se na expiração e regeneração.
- **Capturas finais:** `screenshots/mobile-bridge/desktop-final-1.png` (1480×940) e `screenshots/mobile-bridge/mobile-final-1.png` (390×844), capturadas no app Tauri desta worktree com frontend Vite local, gateway desligado e sem QR/token. Dados pessoais do projeto aberto foram desfocados nas capturas.
- **Limitação funcional:** Etapa 3 valida pareamento e revogação, mas ainda não projeta catálogo/sessões e não aceita prompts. O token continua efêmero em memória. O typecheck global não foi parte do reteste final; permanece conhecido o erro preexistente em `src/services/paint-plan-experiment.ts:220`.

### 4. Interface móvel — base implementada; catálogo e seleção real de contexto pendentes

- **Implementado:** a página HTML embutida no gateway passa do pareamento para a interface após autenticação; mostra estado de conexão/autenticação, campo editável de prompt, áreas preparadas para projeto e sessão, erros de conexão e expiração de credencial.
- O envio permanece desativado no cliente e não existe rota `/v1/messages`. O rascunho existe somente na memória da aba. Projeto e sessão aparecem como controles desativados e explicitamente indisponíveis; nenhum catálogo ou dado sintético é apresentado.
- A conexão é revalidada em `/v1/health` na abertura, ao recuperar visibilidade/rede e a cada 30 s enquanto a aba está visível. Em falha de rede, o rascunho permanece; HTTP 401 limpa o bearer em memória e mostra sessão expirada.
- O layout usa viewport dinâmico, safe areas, rolagem normal (sem controles fixos sobre o teclado) e `interactive-widget=resizes-content` para Android. Teste de viewport reduzido a 390×420 focou o campo e confirmou que permaneceu dentro da área visível; testes Playwright também validaram edição, botão sempre desativado, reconexão e expiração.
- **Validação real:** o usuário confirmou abertura no Android com conexão/autenticação confirmadas. A Normandy listou um dispositivo e removeu o QR automaticamente. A interface foi servida do processo Rust desta worktree por HTTPS do Tailscale; nenhuma rota de prompt foi chamada.
- **Capturas:** `screenshots/mobile-bridge-ui/desktop-final-2.png` (1480×940) e `screenshots/mobile-bridge-ui/mobile-final-2.png` (390×844). São capturas reais da página embutida em viewport de browser, mas o estado de autenticação dessas duas capturas usa um stub Playwright; a autenticação no Android foi validada separadamente.
- **Limite de catálogo:** o gateway ainda não oferece endpoints para escolher projetos/worktrees/sessões; o dispositivo usa somente o contexto ativo exibido no Desktop, sem inventar opções.
- Na conclusão da Etapa 4, a página embutida tinha 20.941 bytes e o preflight HTTPS aplicava o teto de resposta de 32 KiB. A Etapa 5 ampliou a interface e atualizou o limite explicitamente testado; a página continua sem depender de processo Node/Vite no caminho instalado.
- **RAM observada:** no teste ocioso do gateway Rust, delta de +44 KiB working set e +12 KiB memória privada após 2 s. O processo principal Normandy, durante o teste HTTPS, mediu 44,82 MiB working set e 7,23 MiB memória privada; essa amostra não soma processos filhos WebView2 nem o daemon Tailscale.

### 5. Submissão de texto integrada ao fluxo Desktop — aceita após reteste real

- **Implementado nesta worktree:** contexto de projeto/worktree/sessão/modelo validado no Desktop; o modelo enviado é construído a partir do snapshot móvel validado e conferido contra os metadados do assistant. O `RequestId` do gateway é também o `OperationId` no TaskCoordinator; o recibo correlaciona sessão, modelo e `RequestId` OpenCode. Um comando desktop somente leitura consulta o recibo por RequestId e alvo exato; o modal mostra a última correlação. O celular não fornece IDs nem modelo.
- O gateway mantém fila limitada, deduplicação por `RequestId`, bloqueio de pedidos paralelos não resolvidos e recibos terminais distintos: `completed`, `noResponse`, `failed` e `unconfirmed`. Erros de créditos/autenticação/modelo são convertidos em códigos/mensagens públicas seguras; detalhes brutos do provedor não são enviados ao celular.
- Reenvio automático continua desativado. Falha conhecida ou ausência de resposta preserva o rascunho e exige o botão explícito **Tentar novamente**, que cria outro `RequestId`. Repetir o mesmo `RequestId` mantém o recibo original sem nova notificação/disparo.
- **Histórico manual anterior (esclarecido pelo usuário):** foram duas tentativas manuais distintas, não duplicação automática. A primeira usou Gemini sem créditos e não retornou texto; a segunda ocorreu após troca manual para `openai/gpt-6-luna` (`medium`) e gerou `Mobile Bridge funcionando corretamente.`. A resposta correspondeu ao modelo selecionado na segunda tentativa; a troca não é tratada como bug.
- **Falha real de estado corrigida:** anteriormente, `sendMessage` marcava o recibo como aceito antes de validar a resposta pública, e um turno sem texto era mostrado como aceito sem saída. Agora o status terminal `noResponse` mantém a mensagem/histórico, apresenta estado de falha e oferece retentativa explícita; uma resposta só é `completed` quando tem saída pública e o modelo efetivo corresponde à seleção validada.
- **Validação automatizada atual:** 14 testes Rust direcionados e 23 testes frontend direcionados passaram; `vite build` e `cargo build` passaram. `rustfmt --edition 2021 --check` passou nos arquivos Rust do Bridge. `npm.cmd run typecheck` continua bloqueado apenas pelo erro preexistente em `src/services/paint-plan-experiment.ts:220`.
- **Reteste real autorizado, sessão `ses_dfe8992afffeBwVjpz0txGgu5k`:** o usuário relata uma única ação manual e a interface mostrou “sem resposta”/“Desktop bloqueou o envio”. O histórico OpenCode e o snapshot TaskCoordinator, porém, contêm três pares distintos de IDs: `0e0326ba-efeb-4338-a2eb-5c13772d41be` → `msg_2019186e0001lJ2kjhGun02yul`; `4ef5b310-1269-4d43-97ad-bf10db836084` → `msg_2019248f2001cfPRoLw97HASUH`; `4faa2cc9-b6d8-4360-b1e9-d8bb5e3a7654` → `msg_20192faa7001UonOJvmJF3YTbF`. Cada operação terminou `completed`, todas registradas como `openai/gpt-6-luna` (`medium`), com resposta pública `Etapa 5 - Mobile Bridge funcionando corretamente.`. Os horários dos três pedidos OpenCode foram 04:44:04.238Z, 04:44:53.899Z e 04:45:39.378Z.
- **Limite da investigação do bloqueio:** os três pares acima chegaram ao OpenCode com sucesso; o erro reportado não corresponde a nenhum deles. O código público `desktopBlocked` agrega diversos gates anteriores ao `TaskCoordinator`; um pedido recusado nesse ponto não cria OperationId nem mensagem OpenCode. O recibo daquele pedido não pôde ser lido após a parada do Bridge e a build que executou o teste não oferecia consulta desktop de recibos; o RequestId/gate específico não pode ser recuperado retroativamente. A nova consulta por RequestId permite capturar esse diagnóstico em retestes enquanto o gateway está ativo. Não é possível concluir pelas evidências se o alerta era de um quarto pedido, estado visual antigo ou outra tentativa que não chegou ao OpenCode.
- **Conclusão do reteste anterior:** a idempotência para o mesmo RequestId continua coberta por teste; estados `completed`/`noResponse`/`failed`/`unconfirmed`, retentativa explícita e conferência do modelo estão implementados e passam testes automatizados. O alerta daquele teste não foi correlacionado aos três primeiros pares históricos; a evidência posterior por RequestId específico está registrada abaixo.
- **Limpeza:** gateway parado, dispositivo temporário revogado, `tailscale serve status --json` vazio e porta loopback encerrada. A sessão e o histórico foram preservados; a build da worktree continua aberta com o Bridge desligado. Nenhuma inferência adicional foi feita.
- **Capturas reais do app Tauri desta worktree:** `screenshots/mobile-bridge-stage5/desktop-final.png` (recorte do chat para não incluir metadados de outros projetos abertos no perfil) e `screenshots/mobile-bridge-stage5/mobile-final.png` (janela Tauri em viewport retrato de 390×844; não é uma captura do aparelho Android).
- **Limitação de captura desta correção:** a nova tela móvel de falha/retentativa não foi capturada porque a página real só pode ser servida pelo gateway e o Tailscale Serve não foi autorizado. As capturas existentes são da janela Tauri e não substituem uma captura real dessa página móvel atualizada.
- **Preservação:** as sessões anteriores e seus históricos foram mantidos; o Serve permaneceu desligado; a aplicação desta worktree está aberta na sessão de teste usada, sem operação ativa. Nenhuma outra worktree foi alterada.

- **Atualização da investigação (RequestId informado):** `a4f6484d-9fa7-42d4-8ada-a02b96386d6a` é o `OperationId` de uma operação `completed` na sessão `ses_dfe8992afffeBwVjpz0txGgu5k`; o OpenCode registrou `msg_201d621c8001XP1cs1cqDyFWHO` como RequestId do usuário e `msg_201d62217001qITW62qFSgDmFK` como assistant, no modelo `openai/gpt-6-luna` (`medium`), com resposta pública `Recebi sua mensagem de teste.`. Logo, esse RequestId chegou ao OpenCode e gerou resposta. Após o Serve ter sido encerrado, a consulta desktop ao recibo em memória retornou `null`; não foi possível comprovar se o alerta de falha se referia a `a4…` ou a outra tentativa.
- **Reteste ao vivo `dbd5f295-7e47-49cb-bd4a-e6c2eee8c37d`:** a consulta somente leitura ao TaskCoordinator nativo confirmou `OperationId=dbd…`, `status=completed`, sessão `ses_dfe8992afffeBwVjpz0txGgu5k` e OpenCode RequestId `msg_2021c4c7b0014QXny9k75VZSxK`. O histórico OpenCode confirmou usuário `Oi`, resposta `Oi! 👋` de `openai/gpt-6-luna` (`medium`) e `session.idle` com outcome `succeeded`. A trilha runtime em memória contém `session.request.accepted`, `session.status/running`, `session.next.step.started`, `message.part.delta`, `session.next.step.ended` e `session.idle/completed`; nenhum `session.error` foi encontrado para esse intervalo. Sem novo envio/inferência.
- **Limite da captura e causa:** a consulta do recibo `dbd…` retornou `null` porque os recibos do gateway são voláteis e expiram após 10 minutos; quando a captura foi feita, já haviam passado ~18 minutos. O painel desktop retinha o recibo mais antigo `56d04017-b3ba-4f79-adea-c7c34ab21fec`, também rotulado como bloqueado, e a consulta ao gateway não o encontrou mais; portanto aquele texto visível era estado armazenado na UI, não um recibo atual de `dbd…`. No tratamento de exceção do frontend havia um caminho que, mesmo com histórico OpenCode confirmando sucesso e sessão inativa, convertia o envio móvel em `failed`. Corrigido para recuperar o resultado público pelo OpenCode RequestId e conferir o modelo antes de reportar `completed`; sem resposta/modelo incompatível continua falhando ou sem confirmação. O painel desktop agora remove recibo em cache quando a consulta confirma que ele expirou. O erro posterior específico não pôde ser recuperado do recibo expirado.
- **Validação desta correção:** 26 testes frontend direcionados e `vite build` passaram. `npm.cmd run typecheck` continua bloqueado apenas pelo erro preexistente `src/services/paint-plan-experiment.ts:220`. A correção foi validada por fixtures; não foi possível atualizar ao vivo os dois painéis com `dbd…`, pois o recibo expirou e não houve autorização para novo envio/inferência. Gateway/Tailscale Serve permaneceram ativos durante a captura.
- **Operações adicionais observadas após a primeira correção (sem envio feito pela investigação):** `1b3a665c-c528-4d0b-bb45-8d20090a7b8f` e `dbe3a81f-aec0-4d21-a1bc-2379acb76036` têm recibos `completed` e respostas públicas confirmadas no OpenCode. A operação `42ad68a0-68e4-40b9-9b45-8d64a3dcbccb` ficou `noResponse`, embora o histórico OpenCode depois contenha resposta pública final `msg_2023c476b001GEswJVcX1YnJOR` (`Pelo que vi no repositório, ...`) após várias mensagens assistant vazias no mesmo turno. Isso revelou um segundo caminho: `noResponse` era reportado antes da recuperação do histórico, e a busca escolhia a primeira mensagem assistant vazia. A implementação agora aguarda validação do resultado e seleciona a última resposta pública associada ao RequestId. O recibo terminal `noResponse` já gravado é imutável e não foi sobrescrito. A segunda correção passou os testes direcionados e o build, mas ainda não recebeu validação ao vivo; isso exige outra mensagem/inferência, não autorizada.
- **Reprodução offline com histórico OpenCode real:** sem enviar prompt, a versão corrigida de `mobileOpenCodeOutcomeFromHistory` processou o histórico existente de `msg_2023be0f8001Pfbra3ke2nO9Qf` (cinco mensagens assistant, uma com saída pública) e retornou `completed` para o modelo exato `openai/gpt-6-luna` (`medium`); `mobileOutcomeAfterSendError` também preservou `completed` apesar do `noResponse` intermediário. Isso valida a recuperação, não regrava o recibo terminal nem confirma o estado atual da página móvel.
- **Aceite final ao vivo da Etapa 5/8:** uma única mensagem móvel, `RequestId/OperationId=178321b2-a2f2-42b2-bdbf-b69f024ef819`, gerou exatamente uma mensagem de usuário OpenCode `msg_20244bff1001RuC6elsIdpQ5I0` na sessão `ses_dfe8992afffeBwVjpz0txGgu5k`; houve um único assistant `msg_20244c00d001HoKOtwOH031Mpp` com resposta `Oi de novo! Pode testar à vontade — não fico brava, kkk 😄`, e `session.idle` reportou `completed`. O TaskCoordinator tem exatamente uma operação para o OperationId, em `completed`, no modelo `openai/gpt-6-luna` (`medium`). O painel desktop mostrou `Resposta concluída` com o mesmo RequestId e OpenCode RequestId; o usuário confirmou o mesmo estado no painel móvel. O recibo nativo já havia atingido o TTL de 10 minutos no momento da captura final, mas sua exibição de sucesso e os registros TaskCoordinator/OpenCode foram capturados antes do encerramento. Critério de envio único, recebimento na sessão correta, resposta e atualização coincidente dos painéis atendido.
- **Limpeza final:** `mobile_bridge_status` confirmou `running=false`, endpoint nulo e zero dispositivos; `tailscale serve status --json` retornou `{}` e a porta loopback `53583` deixou de escutar. A sessão e o histórico OpenCode foram preservados; nenhum commit, alteração em `main` ou outra worktree foi feito.

### 6. Cliente móvel leve e fluxo QR — interface base entregue na Etapa 4; fluxo completo planejado

- Entregar UI web móvel responsiva servida como asset estático, sem processo Node/Vite em produção e sem guardar histórico de conversa paralelo.
- Fluxo: iniciar bridge no Desktop → escanear QR → confirmar pareamento → escolher projeto/aba/worktree/sessão → revisar/enviar texto → acompanhar aceite/resultado.
- Exibir claramente sessão/projeto ativos, operação em andamento, conectividade, falha/cancelamento e dispositivo pareado; permitir desconexão/revogação.
- **Aceite:** navegadores móveis suportados passam conexão autenticada em HTTPS; foco/rascunho permanecem quando rede cair; nada apresenta aceite como inferência concluída.
- A página móvel oferece autenticação, conexão e rascunho local; catálogo, submissão, notificações e acompanhamento de operações continuam fora do escopo entregue.

### 7. Segurança, resiliência, memória e testes integrados — planejada

- Cobrir TLS, origem, tokens, replay, brute force, entrada malformada, limites de payload, race de troca de sessão, acesso cruzado entre projetos/dispositivos, perda de Wi-Fi, timeout, cancelamento, encerramento/reinício do Desktop e revogação.
- Verificar contagem de threads/conexões/buffers e RAM/CPU em idle e uso; reduzir polling, desligar stream sem assinantes e estabelecer limites antes de ampliar o número de dispositivos.
- Validar IPC/capabilities Tauri, firewall/Windows Defender e comportamento em rede marcada pública/privada; mensagens em pt-BR e logs redigidos.
- **Aceite:** testes com fixtures e execução nativa local autorizada; nenhum teste envia prompt a provedor real sem autorização específica. Aprovação exige critérios das Etapas 2–6 e orçamento de RAM cumpridos.

### 8. Validação de uso controlado e decisão de integração — planejada

- Executar roteiro manual autorizado com telefone e Desktop na mesma rede, primeiro com dados de teste e depois com sessão/projeto escolhidos explicitamente; documentar limites de plataforma, certificado e firewall.
- Atualizar README/CHANGELOG e este roadmap com evidências reais, consumo observado e riscos remanescentes; preparar plano de desativação/revogação.
- Revisar diff/segurança e decidir próximos passos de integração/release separadamente. Não criar instalador, publicar, fazer merge ou migrar dados sem autorização correspondente.
- **Aceite:** evidência distingue mock, fixture, Tauri local e uso real; não há sucesso reportado sem confirmação do OpenCode.

## Planejamento futuro — AI Orchestrator supervisionado pelo celular

Este requisito é uma funcionalidade futura, fora da implementação das etapas atuais do Mobile Bridge. Não altera o gate TLS, o estado nem o escopo da Etapa 2/8. A integração só poderá ser planejada para implementação após definição de produto, contratos suportados pelo OpenCode e aprovações específicas.

- **Ciclo GPT ↔ Normandy:** permitir que o GPT planeje, execute, teste e revise tarefas somente dentro da etapa e dos limites autorizados pelo usuário. O resultado de cada etapa deve distinguir ações concluídas, testes realmente executados, evidências disponíveis e pendências; não afirmar sucesso sem confirmação observável.
- **Notificações e relatório:** ao concluir cada etapa autorizada ou encontrar um bloqueio, notificar o dispositivo pareado e apresentar resumo, testes/resultados, referências às evidências e pendências. Notificações não devem conter prompts, respostas privadas, código, caminhos locais, credenciais ou outros dados sensíveis; os detalhes devem ser consultados após autenticação no aplicativo.
- **Controles móveis:** oferecer `Aprovar`, `Revisar` e `Pausar`. `Aprovar` autoriza somente a transição identificada para a próxima etapa, vinculada à tarefa/worktree e ao resultado apresentado; não concede permissões gerais nem aprova operações sensíveis. `Revisar` registra instruções para a etapa atual sem avançar. `Pausar` interrompe o início de novas ações, solicita cancelamento seguro das operações canceláveis e preserva o estado e os dados ainda não enviados.
- **Gate entre etapas:** é obrigatória uma aprovação explícita do usuário antes de iniciar qualquer etapa subsequente. Ausência de resposta, timeout, perda de rede, push não entregue ou aprovação ambígua nunca contam como aprovação. Aprovações devem expirar, ser revogáveis e rejeitadas se tarefa, worktree ou etapa não corresponderem ao contexto apresentado.
- **Ações sensíveis:** exclusão, sobrescrita irreversível, migração, alteração de credenciais, publicação/deploy e outras ações destrutivas exigem autorização adicional antes da ação. Commit e merge também exigem autorização explícita separada, mesmo após aprovação da etapa. O sistema deve parar e pedir autorização em vez de inferi-la a partir da aprovação de progresso.
- **Isolamento:** toda execução, evidência, aprovação e notificação deve estar vinculada a IDs reais da tarefa, etapa e worktree; não compartilhar contexto entre worktrees. Validar novamente a worktree ativa e o escopo antes de cada ação e antes de aceitar uma aprovação. Nunca expandir a autorização para outra branch, worktree ou projeto.
- **Limites de recursos e custo:** definir limites por tarefa/etapa para RAM, tempo, iterações, chamadas e orçamento de inferência. Respeitar provedor/modelo explicitamente selecionados e as permissões existentes; não fazer fallback silencioso nem inferência paga fora da autorização. Ao atingir um limite, pausar novas ações, preservar estado e notificar o usuário. Os valores serão definidos a partir de medições e de uma política de custo aprovada.
- **Push fora da rede local:** avaliar um relay de notificações externo com conexões de saída autenticadas, sem abrir porta de entrada no Desktop. O push deve carregar apenas identificador opaco e aviso genérico; aprovação ou controle remoto não pode ser autorizado somente pelo payload do provedor push. Ao abrir a notificação, exigir autenticação e confirmação vinculada ao dispositivo/tarefa/etapa. Tokens do relay e credenciais devem permanecer no armazenamento seguro do sistema operacional, ser revogáveis e nunca aparecer em logs, QR ou payloads. Avaliar explicitamente disponibilidade, metadados observáveis pelo provedor, retenção, jurisdição, custos e comportamento offline antes de escolher fornecedor.
- **Gate de implementação:** aprovar separadamente o contrato de supervisão, o modelo de autorização, a política de custo, o mecanismo de push e seus requisitos de privacidade/segurança. Testar pausa, cancelamento, revogação, expiração, duplicidade/replay de aprovação, isolamento entre worktrees e falha do relay antes de habilitar execução supervisionada real.

## Critérios transversais de conclusão

- `127.0.0.1` e autenticação nativa OpenCode permanecem privados; a porta e senha OpenCode nunca são comunicadas ao telefone.
- Cada request remoto é autenticado, limitado, validado no backend e vinculado a um dispositivo, projeto/worktree e sessão autorizados.
- Reconexão e atualização de status não reenviam prompts. Mensagem de sucesso diferencia aceite de submissão e conclusão real da resposta.
- O bridge fica desligado por padrão; sem QR ou token permanente em logs, URL compartilhável, analytics ou storage web acessível sem consentimento.
- RAM é tratada como métrica de aprovação; sem loops de polling persistentes, histórico/estado duplicado ou processo web auxiliar no caminho instalado.
- Alteração visual futura exige capturas reais finais desktop e mobile conforme `AGENTS.md`.

## Fontes da auditoria

`AGENTS.md`, `README.md`, `CHANGELOG.md`, `PRIVACIDADE.md`, `POLITICA-DE-PRIVACIDADE.md`, `src/App.tsx`, `src/components/ChatPanel.tsx`, `src/services/conversation.ts`, `src/services/opencode.ts`, `src/services/project-registry.ts`, `src/services/task-coordinator.ts`, `src/services/workspace-state.ts`, `src-tauri/src/lib.rs`, `src-tauri/src/opencode_v2.rs`, `src-tauri/src/project_registry.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json` e `src-tauri/Cargo.toml`.
