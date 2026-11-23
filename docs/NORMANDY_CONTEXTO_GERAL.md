# Normandy Desktop — contexto técnico geral

> **Memória viva do projeto.** Consultar antes de tarefas relevantes e atualizar apenas as seções afetadas quando houver implementação, correção ou decisão importante. Este documento registra evidências do repositório; não substitui código, testes, changelog, roadmaps específicos nem autorização do usuário.

**Auditoria registrada em:** 2026-11-21
**Referência:** branch `main`, commit `067fecc` (`Merge branch 'dev/3d'`).
**Versão declarada nos metadados:** `0.1.1`; código-fonte em migração/evolução, não implica publicação dessa versão.
**Escopo:** inspeção somente leitura de branches/worktrees e documentação versionada na `main`. Não foram executados testes, builds, inferências ou operações remotas nesta auditoria.

## 1. Como ler este documento

- **Implementado na main:** existe no HEAD versionado de `main`, não significa que todo cenário foi validado.
- **Validado:** há registro explícito de teste, execução ou evidência em `README.md`, `CHANGELOG.md` ou relatório referenciado. O tipo de validação (unitária, simulada, preview, Tauri real, inferência) é indicado; esses níveis não são equivalentes.
- **Planejado/experimental:** roadmap, prova de conceito ou código isolado sem integração funcional aprovada.
- **Hipótese:** dedução técnica que ainda precisa de evidência; não tratar como fato.
- **Delta local:** alterações não commitadas da worktree, não atribuídas automaticamente à branch nem declaradas integradas.

O `README.md` contém o inventário funcional e procedimentos operacionais mais extensos. O `CHANGELOG.md` contém evidências e status incrementais, inclusive resultados de validações. `MIGRACAO-OPENCODE-V2.md`, roadmaps e relatórios em `references/` continuam sendo fontes específicas. Esta memória os resume e aponta limites, sem substituir ou reescrever seu histórico.

## 2. Estado do repositório e integração

### 2.1 Referência `main`

- HEAD observado: `067fecc` (`Merge branch 'dev/3d'`); `main` está **3 commits à frente** de `origin/main` (`bb6d1ec`). Portanto, “main” nesta memória é a branch local examinada, não necessariamente o estado publicado no remoto.
- A sequência local inclui a integração de OpenCode v2/workspaces, coordenação de workspace/tarefas e os commits `d41a725` e `3b1587b` de Estúdio 3D/multivista. A branch `dev/3d` (HEAD `3b1587b`) é ancestral da `main`; o seu trabalho versionado relevante está integrado.
- **Atenção: worktree principal suja.** Durante a auditoria havia modificações não commitadas em `CHANGELOG.md`, frontend, Rust, scripts e testes, além de arquivos novos. Entre os arquivos alterados estavam `src-tauri/src/task_coordinator.rs`, `project_environment.rs`, `studio3d_visual_hull.rs`, `src/App.tsx`, `src/services/task-coordinator.ts`, `workspace-state.ts` e `opencode.ts`. Arquivos novos incluíam `RegisteredProjectServersInspector`, `project-server-inspector` e configurações/scripts de validação. Esses deltas não foram revisados funcionalmente nem são considerados parte comprovada do HEAD; preservar e verificar o status antes de qualquer tarefa subsequente.
- **Acesso externo do OpenCode:** `opencode.json` mantém `external_directory: "*" = "deny"` e exceções originais para `C:\Users\Sille\Desktop\Projetos` e a raiz Normandy; foi adicionada exceção exata para `D:\Projetos\Games\Gta Cassino\openrp-original` e descendentes. `AGENTS.md` documenta o mesmo limite, sem autorizar diretórios vizinhos. `edit` e `bash` continuam exigindo `ask`. Aplicação efetiva depende de nova sessão/processo OpenCode, não reiniciado nesta tarefa.
- `CHANGELOG.md` também estava modificado na worktree; `README.md` estava limpo na `main`. A descrição desta memória usa ambos presentes no momento da auditoria, e as anotações locais do changelog não são atribuídas ao HEAD sem confirmação no histórico do Git.

### 2.2 Branches e worktrees observadas

| Branch/worktree | Posição observada | Conteúdo/situação | Integração na main |
|---|---|---|---|
| `main` — workspace principal | `067fecc`, 3 commits à frente de `origin/main`; worktree com mudanças locais | Referência desta auditoria. | Referência local escolhida pelo usuário; alterações sujas não são commits integrados. |
| `dev/3d` — `C:\Users\Sille\Desktop\Projetos\normandy-desktop-3d` | HEAD `3b1587b`, igual a `origin/dev/3d`; arquivo não rastreado em `references/axel-ryder/multiview/` | Estúdio 3D, TRELLIS, multivista e refinamento. | Commits de produto estão integrados à `main`; o arquivo não rastreado é local da worktree e não foi inspecionado/alterado. |
| `dev/espelho` — `C:\Users\Sille\Desktop\Projetos\normandy-desktop-espelho` | HEAD `7d9454c`, igual a `origin/dev/espelho`; worktree limpa | Incrementos de preferências e autonomia estética local do Espelho. | **Não integrado.** A branch diverge da `main` e contém mudanças específicas em 27 arquivos. |
| `feature/visual-qa` — `C:\Users\Sille\Desktop\Projetos\Normandy-Visual-QA` | HEAD `533dfab`, 6 commits à frente de `origin/feature/visual-qa`; worktree com alterações/deleções e arquivos novos | Captura real autorizada de janela, mudanças adicionais em transportes de IA visual/3D e roadmap 2.1 no estado local. O roadmap anterior aparece deletado e o roadmap corrigido está não rastreado. | O commit `533dfab` integrou a `main` então atual à branch; **os commits exclusivos do QA não estão na main**. Alterações locais subsequentes também não estão integradas. |
| `backup/visual-qa-before-sync-20261119` e `origin/feature/visual-qa` | apontam para `8c3b338` | Snapshot anterior à sincronização da feature de QA. | Não integrar como se fosse a versão atual da feature. |
| Worktrees detached em `bb6d1ec` (`normandy-main-bb6d1ec` e `normandy-desktop-build-bb6d1ec`) | snapshot antigo do `origin/main`; no worktree de build foi observado `src-tauri/src/project_registry.rs` modificado | O snapshot de build tem delta local; não foi alterado. Um registro temporário em `%LOCALAPPDATA%\Temp\opencode` estava marcado como prunable/inacessível. | Snapshot anterior à main local; não é fonte de funcionalidades recentes. |
| `normandy-desktop-release-snapshot-forms-v227-20261118` | detached em `5e371ed`; muitos arquivos modificados e novos, pastas `release-backups/` e `screenshots/` | Snapshot/ambiente com trabalho local amplo; não foi alterado. | Não é a `main` corrente; todos os deltas ficam fora desta auditoria funcional. |

**Importante:** lista de branches não equivale a funcionalidades prontas no produto. Mudanças só em `dev/espelho`, `feature/visual-qa`, snapshots ou arquivos locais não devem ser descritas como integradas à `main`. Os estados de worktree são retratos da data da auditoria e devem ser atualizados em nova consulta.

## 3. Arquitetura e infraestrutura

### Objetivo e funcionamento

Aplicação Windows desktop construída em Tauri 2, com React/TypeScript estrito/Vite/SCSS no frontend e Rust para IPC, processos nativos, arquivos, validação de segurança e transporte autenticado. O OpenCode permanece o motor de agentes, modelos, ferramentas, sessões e inferência; a Normandy fornece interface, isolamento e integração, não um segundo motor de IA.

### Arquivos e dependências principais

- Aplicação: `src/App.tsx`, `src/main.tsx`, `src/components/`, `src/services/`, `src/styles/main.scss`, `src/types.ts`.
- Backend: `src-tauri/src/lib.rs` e módulos Rust especializados; configuração `src-tauri/tauri.conf.json`, capability `src-tauri/capabilities/default.json`.
- Empacotamento e scripts: `package.json`, `src-tauri/Cargo.toml`, `scripts/`, `packaging/msix/`.
- Stack/dependências: Tauri 2, React 19, TypeScript, Vite 6, Vitest, Three.js 0.180; dependências Windows/Rust incluindo `windows-sys`, Tokio e `reqwest` com Rustls.

### Implementado e evidência

- Interface em pt-BR, tema escuro azul/ciano, avatar oficial `references/normandy-avatar.png`, layout adaptável à janela e seleção nativa de diretório.
- Fronteiras intencionais: componentes React apresentam estados; serviços TS orquestram contratos; Rust lida com sistema operacional, processos, armazenamento e OpenCode.
- `default.json` declara `core:default`, diálogo de abertura, opener e clipboard-manager para escrita de texto. A política atual não deve ser interpretada como isolamento de sandbox do processo Win32; a integração Tauri tem confiança de desktop.
- Os testes descritos no changelog são direcionados por módulo; existem validações em fixtures, previews, Tauri DEV e execução local real em áreas específicas. Esta auditoria não repetiu validações.

### Limitações, riscos e melhorias

- A auditoria de privacidade `PRIVACIDADE.md` é histórica (31/10/2026, base original OpenCode v1); consultar `MIGRACAO-OPENCODE-V2.md` e o código atual para comportamento v2. Ela aponta HTTP sem TLS em loopback, permissão `opener:default` possivelmente mais ampla que o uso, além de validação pendente para MSIX instalado.
- Recomenda-se manter um mapa de comandos IPC, capabilities, armazenamento e limites de confiança atualizado conforme módulos mudarem; reavaliar permissões do opener e registrar validação de MSIX apenas após execução autorizada.
- Roadmap geral não substitui validação por release: builds e instaladores locais não significam assinatura, instalação, publicação ou certificação.
- **Origem:** stack-base em `main`; funcionalidades exclusivas listadas nas seções abaixo têm seu próprio estado de branch.

## 4. OpenCode, modelos, sessões e atividade

### Objetivo e funcionamento

OpenCode v2.2.5 é iniciado pelo backend Rust em instâncias gerenciadas separadas para Projeto e Conversa livre. A comunicação é autenticada, em loopback, por porta dinâmica; o frontend não recebe senha. Perfis armazenam configuração, sessões, modelos e credenciais em contextos separados. Catálogo de provedores, seleção explícita de modelo/variante, mensagens, anexos, permissões, eventos SSE, health e histórico usam contratos do OpenCode instalado.

### Arquivos principais

- `src-tauri/src/opencode_v2.rs`, `src/services/opencode.ts`, `src/services/opencode-events.ts`, `src/services/conversation.ts`, `src/services/connection-health.ts`, `src/services/instruction-context.ts`.
- UI: `src/App.tsx`, `ChatPanel`, `SettingsDialog`, `ActivityPanel`, `SessionStatusPanel`, `TaskProgressPanel`.
- Runtime/provisionamento/migração: `scripts/provision-opencode-v2.mjs`, `scripts/migrate-opencode-v2.mjs`, `scripts/validate-desktop2-migration-copy.mjs`, `MIGRACAO-OPENCODE-V2.md`.

### Implementado e realmente validado conforme registros

- Provisionador v2.2.5 fixa release, hash do ZIP e executável, verifica Authenticode e versão; instala o binário em caminho ignorado pelo Git e os hooks Tauri o chamam antes de dev/build. NSIS inclui o executável e licença MIT.
- Servidor usa `127.0.0.1`, porta dinâmica, senha aleatória de 256 bits gerada/guardada em Rust e passada via ambiente do processo. Cliente desativa proxy e redirects; inicia o executável diretamente, sem shim ou shell. Job Object encerra somente processo próprio e descendentes.
- README registra health, sessões e troca de mensagens reais validadas. Catálogo distingue integração disponível/autenticação; escolha de modelo não é inferência e não implica sucesso.
- SSE e Atividades apresentam ações observáveis, erros, permissões e estados do servidor. O progresso estruturado usa dados oficiais de `todowrite`, tool-parts e históricos; estados sem prova ficam sem confirmação. Continuação exige consulta do estado e envio explícito, sem replay automático.
- Suporte a anexos multimodais e análise visual, preservando os bytes e papéis. Qwen3-VL local requer evidência mtmd de codificação de imagem antes de aceitar resultado. Resultados de ferramentas e mensagens públicas são exibidos sem raciocínio privado.

### Limitações, riscos, roadmap

- A migração dos dados reais v1→v2 **não está concluída**. `MIGRACAO-OPENCODE-V2.md` documenta bloqueio por objeto snapshot ausente/inventários divergentes e procedimento isolado com cópia verificada, comparação de IDs/diretórios e rollback. Não executar migração real sem autorização separada.
- Inferência real depende de provedor/modelo selecionado e pode consumir quota. Vários casos de SSE, perguntas e permissões só podem ser validados em execução real autorizada. OpenCode v2.2.5 não expõe API oficial de resposta para certas ferramentas `question`; a interface não deve simular esse contrato.
- HTTP em loopback não oferece TLS; processos locais equivalentes podem observar tráfego. Assinatura/runtime e configuração não provam identidade do provedor nem inferência realizada.
- Há testes relatados para módulos específicos; integração concorrente real e algumas sequências de troca/reconexão continuam pendentes em changelog. Delta local da `main` altera coordenador/estado de workspace; não considerar validado/integrado até revisão e commit próprios.
- **Origem:** integração v2/workspaces está na `main` local; a migração final dos perfis reais é pendente, não uma feature de branch.

## 5. Projetos, worktrees, sessões e abas

### Objetivo, implementação e arquivos

O catálogo local identifica projetos por UUID Normandy, repositório/worktrees, aliases e metadados; abas restauram seleção, sessão e worktree. `src/services/project-registry.ts`, `workspace-state.ts`, `task-coordinator.ts`, módulos Rust `project_registry.rs`/`task_coordinator.rs`, componentes de navegação/projeto e `src/App.tsx` concentram a funcionalidade.

Fase 1 mantém compatibilidade com chaves legadas baseadas em caminho e associa worktrees apenas quando `git-common-dir` prova o vínculo. Fechar aba não exclui projeto nem dados. Fase 2 mantém estado transitório isolado por instância+ProjectId+WorktreeId e SessionId; mensagens, rascunho/anexos, modelo/agente, eventos, tarefas e operações mantêm contexto de origem. A alternância é protegida durante atividades em andamento.

O coordenador nativo e UI relatados suportam limite configurável de uma ou duas operações (padrão 2), isolamento por sessão/worktree e recuperação de contexto. UI tem sessão selecionável, status, sessões, logs e atividades. `Ambiente do Projeto` inspeciona Git/worktrees e servidor local; servidor localhost é confirmado explicitamente e processos iniciados são gerenciados em Job Object.

### Validação, limitações e próximos passos

- A integração Tauri QA de navegação A→B→A da Fase 3 foi executada com sessões OpenCode distintas e mock loopback; a associação por projeto/sessão e a preservação dos estados foram confirmadas. A Fase 4A também teve concorrência real no Tauri QA validada abaixo; não houve chamadas a modelos externos.
- Execução concorrente por abas e envio plenamente paralelo não devem ser presumidos: o README registra gate de envio global e restrições de troca de workspace em estados ativos.
- `Finalizar etapa` apresenta fluxo de commit/push/PR/merge com confirmações, mas foi testado somente com operações simuladas. Não considerar push/merge real validado nem acioná-lo sem autorização.
- Próximas tarefas: manter cobertura de falha/reconexão e revisar os demais deltas locais do coordenador; a validação relatada aqui não representa uma revisão integral de todos os arquivos não commitados.
- Diagnóstico do localhost/CMD: o registro Git iniciava `git.exe` sem `CREATE_NO_WINDOW`, embora os demais comandos Git/Node/PowerShell do ambiente já o fizessem; agora executa oculto e mantém saída capturada. A associação listener→worktree percorre pais Node/Wrangler em limite de profundidade e interrompe nos processos-raiz Normandy/OpenCode. O status prioriza frontend HTML vivo sobre falha terminal antiga, exclui a origem própria do WebView QA e limpa seleção manual que falhou, usando somente substituto frontend verificado. Serviços OpenCode são reconhecidos pelo PID/nome e JSON HTTP é identificado como API/backend; backend HTTP associado sem frontend bloqueia start genérico para prevenir duplicação. Testes direcionados TS (33) e typecheck, Rust `project_environment` (30) e registro/worktrees (1) passaram. Em Tauri QA Windows isolado, o IPC identificou :4096 como OpenCode, rejeitou fixture API JSON, removeu a seleção antiga, excluiu Vite QA da descoberta, detectou frontend worktree fixture e `project_dev_server_start` o reutilizou sem processo adicional. Capturas desktop/mobile em `screenshots/project-environment-server-recovery/`. Não havia Normandy instalada/listener 4096 no início; o relato histórico da instalação não foi reproduzido diretamente. Nenhum processo preexistente foi encerrado.
- Diagnóstico do localhost/CMD: o registro Git iniciava `git.exe` sem `CREATE_NO_WINDOW`; seleções manuais recusadas eram persistidas como falhas e status terminal antigo ocultava frontends posteriores. Corrigido com janela oculta mantendo pipes/stdout, preferência por frontend vivo, descarte de seleção inválida, classificação de resposta API/OpenCode, associação limitada pela árvore pai e bloqueio de start genérico sobre backend HTTP da mesma worktree. Validação: 33 testes frontend + typecheck, 30 testes Rust do `project_environment` e 1 teste de registro/worktrees. Em Tauri QA Windows isolado, o IPC identificou :4096 como OpenCode, rejeitou fixture API JSON, removeu a seleção velha, excluiu a própria porta Vite QA, detectou frontend associado :60046 e `project_dev_server_start` o reutilizou sem criar outro processo. Capturas desktop/mobile reais em `screenshots/project-environment-server-recovery/`. Não havia processo/listener Normandy instalado nem listener 4096 no início; a causa histórica exata da instalação não foi reproduzida, mas a porta OpenCode foi confirmada na instância QA. Nenhum processo preexistente foi encerrado.
- **Origem:** Fases 1–4A versionadas na `main` local; o delta local da `main` inclui ajustes adicionais de coordenador que precisam revisão. Recursos de commit/PR registrados no README são simulados.

- Correção de inicialização/localhost Windows nesta worktree `main`: o `git rev-parse --git-common-dir` do registro não configurava `CREATE_NO_WINDOW`, embora os demais comandos Git/Node/PowerShell do ambiente já o fizessem; agora executa oculto e mantém saída capturada. A associação listener→worktree percorre pais Node/Wrangler em limite de profundidade e interrompe nos processos-raiz Normandy/OpenCode. O status agora prioriza frontend HTML vivo sobre falha terminal antiga, exclui a origem própria do WebView QA e limpa seleção manual que falhou, usando somente substituto frontend verificado. A porta OpenCode e respostas JSON/backend são rejeitadas como alvo manual; backend HTTP associado sem frontend bloqueia start genérico para prevenir duplicação. TS (33 testes + typecheck), Rust project_environment (30 testes), registro/worktrees (1) passaram. No Tauri QA Windows isolado, o WebView usou `com.normandy.desktop.connectionqa`; OpenCode local ocupou :4096/:4097, a tentativa em :4096 foi diagnosticada explicitamente, frontend fixture associado em :60046 foi reutilizado sem criar processo adicional. Capturas reais desktop/mobile: `screenshots/project-environment-server-recovery/desktop-final.png` e `screenshots/project-environment-server-recovery/mobile-final.png`. Não havia listener Normandy na porta 4096 no início; não foi possível associar a reclamação a um PID histórico da instalação. Nenhum processo preexistente foi encerrado.
- Revalidação direcionada posterior: a fixture Windows de associação listener→worktree usa JavaScript válido para reportar o PID do processo filho de PowerShell. Os 31 testes Rust de `project_environment` e os 14 testes de `ProjectEnvironmentSection.test.tsx` passaram. Esta revalidação não substitui uma nova reprodução na instalação histórica; nenhuma conexão/processo preexistente foi encerrado.
- Navegação entre worktrees — a correção anterior, que trocou a chamada de seleção por abertura do projeto, não resolveu abas de worktrees relacionadas: o catálogo agrupa diretórios com o mesmo `git-common-dir` sob um `ProjectId`, mas identificava abas apenas pelo `ProjectId`. Assim, Mobile Bridge e Visual QA compartilhavam identidade, trocavam contexto de worktree sem abas independentes. O registro agora persiste abas como pares `ProjectId + WorktreeId`, mantém a lista `openProjectIds` compatível e migra registros legados mapeando cada projeto aberto à worktree selecionada. A seleção nativa cria/ativa o par de modo atômico; sessões seguem associadas à worktree. Validação: 7 testes Rust de `project_registry`, 14 testes frontend direcionados e typecheck passaram. Em Tauri QA isolado foram registradas três worktrees do mesmo repositório (worktree atual, Normandy-Mobile-Bridge, Normandy-Visual-QA); a sequência de cliques ativou cada uma com `openProjectTabs=3`, e o rascunho sentinel voltou em cada aba após alternância completa, sem alteração dos arquivos dos projetos. Capturas Tauri reais: `screenshots/project-tabs/desktop-final-4.png` e `screenshots/project-tabs/mobile-final-4.png`. O teste de `WorkspaceStateStore` confirma mensagens/rascunhos/sessões isolados em três contextos com o mesmo ProjectId; o teste Rust confirma IDs de sessão preservados ao alternar worktrees. A Tauri QA não usou OpenRP: não foi possível ler os `AGENTS.md` ancestrais daquele projeto sob as permissões locais, apesar da autorização do usuário para a leitura; não houve acesso aos dados dele. Nenhuma inferência foi feita.
- QA Tauri isolado `com.normandy.desktop.connectionqa` (Vite :1451, CDP :9342): fechei pela UI e reabri a aba do projeto registrado na worktree principal. O UUID permaneceu cadastrado, saiu de `openProjectIds` ao fechar e voltou selecionado ao reabrir. Fixtures Node criadas só para a QA responderam HTML em :1455 e JSON auxiliar em :1456; após reabrir, o IPC nativo e a UI recuperaram `http://127.0.0.1:1455/` com `verifiedForWorktree=true` e HTTP 200. :1456 não apareceu como frontend. As duas fixtures QA foram encerradas pelos PIDs próprios; após a limpeza, a UI indicou servidor parado (a URL permaneceu apenas no campo, sem status conectado). As portas QA reservadas :1451/:9342 e demais serviços preexistentes não foram encerrados ou alterados. O WebView QA ficou aberto ao fim da validação. Não foi gerado instalador desta alteração; o delta permanece não commitado.
- Fase 4A/8 — correção do cancelamento e integração: `ChatPanel` podia resolver uma chave legada pelo diretório antes de `ProjectRegistry` hidratar ProjectId/WorktreeId, mantendo o botão de cancelar oculto mesmo com `canCancel=true` na sessão correta. `App.tsx` agora fornece o `WorkspaceContext` real pelo `WorkspaceSectionContext`; ChatPanel passa a ler esse contexto atualizado. Teste de regressão em `ChatPanel.report.test.tsx`; 11 testes direcionados e typecheck passaram. Em Tauri QA `com.normandy.desktop.phase4a8qa` com provider fake `normandy-mock` em loopback :21425, o botão ficou visível/habilitado; o clique encerrou a resposta pendente, com status de sessão `cancelled`, `sending=false`, sem resposta terminal do mock. Capturas finais reais: `screenshots/chat-cancellation/desktop-final-2.png` e `screenshots/chat-cancellation/mobile-final-2.png`.
- A mesma Tauri QA percorreu A→B→A por cliques nas abas: ProjectId, WorktreeId e SessionId permaneceram estáveis; o rascunho sentinel criado em B reapareceu em B, o estado cancelado/mensagens de A retornaram em A e não houve vazamento entre conversas. Uma execução simultânea A/B alcançou duas operações nativas monitoradas e pico de duas respostas no mock local (`maxConcurrentOperations=2`, `peakActiveRequests=2`); A/B mantiveram mensagens em sessões distintas. As operações terminaram e o snapshot ficou sem operações ativas. Nenhum modelo remoto/crédito pago foi utilizado.
- Fase 4B.1/8 (delta local não commitado): botão `+` lista worktrees do projeto ativo e permite ativar uma em nova aba; oferece criação nativa de branch `normandy/worktree-<timestamp>` e pasta irmã baseada no HEAD, sem copiar alterações locais, mantendo a opção de adicionar pasta. A criação usa `git worktree add` em worker bloqueante, desativa hooks Git e registra a nova árvore sob o `git-common-dir` existente. O gate nativo segue exclusivo por worktree/diretório, com concorrência entre worktrees conforme limite. Validação direcionada: 40 testes frontend, typecheck, 8 testes Rust de `project_registry` e 13 de `task_coordinator`; `rustfmt --check` e `git diff --check` aprovados. Em Tauri QA isolado `com.normandy.desktop.phase4b1qa`, fixture Git local: seleção pelo `+`, criação da nova árvore via IPC/UI, alternância/restauração de rascunhos confirmadas. Nenhuma mensagem/inferência foi submetida. Capturas reais em `screenshots/project-tabs/desktop-final-6.png` e `screenshots/project-tabs/mobile-final-6.png`; nenhuma aba de operação estava ativa no instante das capturas. O repositório Git fixture e seu perfil Tauri QA permanecem isolados na pasta temporária local; não foram limpos porque a operação de remoção foi bloqueada pela permissão local.
- Continuação de layout Fase 4B.1 nesta worktree `feature/4b1-tabs-layout` (`b8631b6`): abas de projeto/worktree movidas da faixa superior para a linha do cabeçalho `Logs / Terminal`, mantendo a altura disponível para conversa e os mesmos callbacks/estado do registro. Testes `ProjectTabs`/`ActivityPanel` (32) e typecheck passaram. `npm run tauri:qa` compilou e iniciou a janela nativa após provisionar e validar o runtime oficial OpenCode v2.2.5; o smoke permaneceu em execução e atingiu o limite do comando, sem roteiro CDP direcionado nem capturas finais desktop/mobile nesta continuação. A inspeção visual de layout Tauri e as capturas permanecem pendentes.
- Fase 4B.2/8 — `npm run tauri:phase4b2` cria fixture Git bare com duas worktrees órfãs (sem commits), duas sessões OpenCode separadas sob o mesmo ProjectId, perfil Tauri QA efêmero e provedor mock loopback. Reteste final acionou pela UI Tauri os botões Enviar de A e B e Cancelar de B; o mock observou `peakActiveRequests=2`, marcadores `todowrite` independentes, uma resposta A concluída e o stream B cancelado sem resposta final. O coordenador rejeitou outra operação em A com erro de conflito na mesma worktree; snapshot final: A `completed`, B `cancelled`, zero operações ativas. Histórico OpenCode mostrou a resposta final somente em A. Tauri compilou com cinco warnings Rust preexistentes; `node --check` e `git diff --check` passaram. QA usou :1452/:9343 e mock :21426, preservando o Vite preexistente em :1450; fixture, configuração e appdata temporários foram removidos. As primeiras tentativas de fechar a janela via CDP produziram `PostMessage`/`0x80070578`; o roteiro agora fecha pela API nativa de janela e o reteste final terminou sem essas mensagens. Sem inferência paga, commits, merges, alteração de worktrees existentes ou encerramento de processos preexistentes.
- Investigação libuv: o repositório e os logs recentes de Windows Application Error/WER não contêm a mensagem/call stack da asserção; nenhuma entrada recente mencionou `libuv`, Normandy, OpenCode ou Node. A Tauri QA permaneceu funcional durante cancelamento, alternância e concorrência e encerrou sem crash report. Assim, estabilidade foi confirmada no cenário reproduzido, mas a causa histórica exata da asserção permanece não atribuída; exigir uma RCA do evento original depende de obter seu texto/log.

### Screenshots locais compartilhadas — delta local em validação

- A continuação atual adiciona capturas Playwright reais de páginas localhost ao painel **Previews / Screenshots** e persiste as novas imagens no diretório local de dados da Normandy, em vez de vinculá-las exclusivamente à worktree de origem. Capturas automáticas antes/depois/comparação também são copiadas para a biblioteca compartilhada; os originais locais permanecem intactos. A listagem/leitura apresenta a biblioteca em outros projetos/worktrees, junto das imagens `previews-ui`, `.normandy/screenshots` e `screenshots/` do projeto.
- Após uma tarefa comum, a captura automática é condicionada à presença de diff verificável em arquivos visuais/de interface. O classificador abrange estilos e interfaces, formatos comuns de modelos 3D, texturas, cenas/mapas, animações/shaders, código em diretórios de apresentação e dados estruturados em pastas denominadas cenas, níveis, mapas, mundos, ambientes, cenários ou estágios. Exclui documentação, testes, sourcemaps e código/configuração técnica genérica. Sem alteração visual não há captura. O serviço detecta a worktree ativa, reutiliza frontend localhost confirmado para ela e revalida seleções salvas. Sem frontend associado, consulta scripts declarados por `package.json` e inicia apenas `dev`/`start:dev` preferencial ou um único script não ambíguo; ambiguidade/ausência ou falha em consultar listeners bloqueia a inicialização para evitar duplicados. Listeners só são considerados frontend após resposta HTML válida; APIs/backend não são alvo. O processo nativo permanece associado à worktree, e a captura aguarda status pronto e confirmação visual da página/canvas. Servidores existentes e de outras worktrees não são encerrados. A captura usa `screenshots/<rota>/` no projeto e dispara atualização da galeria; o item de atividade contém o caminho relativo real da imagem.
- Teste direcionado de `task-conclusions` passou com 18 testes após incluir casos de modelos, texturas, cenários, animações, shader/UI e exclusões técnicas. Essa evidência cobre classificação de caminhos por fixtures, não validação de captura real em cada motor/formato; extensões fora dos padrões e dados em pastas não reconhecidas continuam sem gatilho automático.
- A URL é limitada a HTTP/HTTPS loopback sem credenciais/query/fragmento; rota local é validada, saída PNG é conferida, tamanho máximo é 20 MiB e dimensões são limitadas. A galeria mantém abertura ampliada e acesso à pasta compartilhada; para canvas/jogos, captura apenas viewport por padrão. Execução manual de autenticação não lê nem persiste credenciais.
- Validação inicial desta alteração: suítes direcionadas de captura automática e ambiente (19 testes) e `npm run typecheck` passaram. A execução real autorizada do OpenRP usou `npm run dev` e a entrada Guest existente, sem senha ou credenciais; a fachada foi capturada em `D:\Projetos\Games\Gta Cassino\openrp-original\screenshots\casino\grand-casino-facade-67-91-20261121-final.png`. O roteiro confirmou HTTP 200, entrada Guest, HUD e canvas visível. Nenhum código do jogo foi alterado e o servidor iniciado para a captura permaneceu ativo; listeners preexistentes foram mantidos. Essa evidência cobre essa worktree/projeto, não todos os motores.
- Integração da galeria: `project_previews_ui_list` percorre `screenshots/<pasta>/`, valida e registra PNGs da worktree; `project_previews_ui_image_read` aceita a mesma raiz contida e revalida tamanho, timestamp e assinatura. `ProjectPreviewsGallery` escuta `normandy:project-screenshots-updated`, e `captureTaskVisualChange` chama o mesmo `captureAutomaticVisualScreenshot` que gerencia servidores. O painel foi confirmado em Tauri real isolado, com IPC listando/lendo o PNG existente do OpenRP e o cartão renderizando a imagem como data URL PNG completa (1600×1000). `npm run tauri:qa` configura identificador/perfil `com.normandy.desktop.qa`, target separado `src-tauri/target/qa-isolated`, Vite 127.0.0.1:1450 e CDP loopback 127.0.0.1:9341; a execução falha fechada quando essas portas estão ocupadas. O registro do OpenRP ocorreu somente no catálogo local isolado QA; o repositório do jogo não foi alterado. Instalação e outros processos preexistentes permaneceram ativos.
- **Origem:** alterações ainda não commitadas na worktree local `main`; não declarar integradas às demais branches por ausência de commit/merge.

## 6. Estúdio 3D, TRELLIS.2 e multivista

### Objetivo e arquitetura

Área independente do projeto ativo para criar/organizar referências e modelos, gerar malhas localmente, inspecionar GLB, revisar resultados e só importar para Assets mediante ação explícita. O frontend usa Three.js e serviços `src/services/studio3d-*`; backend Rust em `studio3d_generation.rs`, `studio3d_trellis*.rs`, `studio3d_multiview.rs`, `studio3d_visual_hull.rs` e `studio3d_topology*`.

### Implementado na main

- Biblioteca de Assets pessoais usa Asset ID/SHA-256; referências múltiplas por item, perspectiva/finalidade/prioridade, papéis, ordenação, revisão e histórico. Contrato de multivista valida assets, escopo e capacidades; dados são persistidos sem inferir que motores single-image combinaram as vistas.
- TripoSR/Modelado 0.2.0 executa em processo isolado via DirectML; runtime `trellis.cpp` v0.8.1/Vulkan tem configuração local própria, hashes verificados e execução TRELLIS separada. GPU pode ser exigida; fallback CPU é rejeitado. Progresso, timeout/cancelamento, logs em staging, validação de GLB e SHA antes da persistência; runtime/pesos não são empacotados pelo app.
- Visual Hull, revisão de GLB e inspeção topológica/visual. `Somente geometria` passa `--no-texture`; modo completo permanece padrão. Visualizador suporta inspeção/comparação de versões e seleção manual de faces com preview PBR temporário sem alterar GLB/Assets.
- README/changelog registram geração TripoSR real no Tauri DEV por DirectML e execução TRELLIS geometry-only em runtime CPU post-replay, com métricas e renders. Isso não comprova qualidade geral, prontidão para jogo, rig ou animação.

### Multivista: limites e estado real

- RIFFSHOT Etapa 1/8 persistida e validada em Tauri: metadados para até 12 perspectivas, seleção explícita por operação, hash, validação e preflight. Modelado/TripoSR e `trellis.cpp` continuam recebendo **uma única imagem**; vistas adicionais são preservadas para contexto/revisão, não para reconstrução multivista. A etapa é preparação, não reconstrução.
- Visual Hull Fase 2B foi exercitada em sandbox Tauri real, mas gerou envelope grosso e visualmente infiel; métricas do holdout não autorizam declarar fidelidade geométrica. Fases experimentais/experimentos 2C–2E não foram aprovados para integração. O roadmap específico informa etapa atual e limitações.
- Refinamento 4E.2B permite revisão e snapshot imutável. Aprovação visual não certifica topologia, rig, animação ou qualidade de jogo. UV, classificação de regiões e pintura têm provas/experimentos parciais; seleção manual é o fluxo regional interativo descrito na main.
- Pintura/texturização automática de uma malha aprovada segue **planejada**. Provas StableGen/SDXL e multivista produziram candidatos inadequados/incompletos em staging; não estão integradas nem foram aprovadas como saída de produto. O roadmap de pintura 5B definiu contrato JSON e avaliadores experimentais com abstenção; não há chamada de IA integrada/validada nem autorização automática de pintura.
- TRELLIS.2 oficial de texturização shape-conditioned e outras alternativas têm requisitos incompatíveis ou não confirmados para a estação AMD/Vulkan documentada. Não confundir o motor `trellis.cpp` local (image-to-3D) com texturização de uma malha arbitrária.

### Testes, riscos, tarefas e origem

- Existem testes unitários e preflight nativo/multiview; são documentados testes Tauri reais de persistência de referências e execução de geração específica. Inferências/modelos caros só são executados com autorização expressa.
- Riscos: confundir imagem selecionada com conjunto realmente consumido; métricas heurísticas como semântica; reportar topologia incompleta como manifold; operações custosas/GPU e recursos em staging; revisão de licenças do runtime/pesos. Próximo foco é terminar Etapa 2 multivista/qualidade e escolher abordagem de textura após teste isolado autorizado e evidência de hardware.
- **Origem:** `dev/3d` (`d41a725`, `3b1587b`) incorporada à `main` local por `067fecc`. O branch tem ainda um diretório local não rastreado de referências multiview; não está integrado nem foi modificado.
- Roadmaps/evidências a preservar: `README.md`, `CHANGELOG.md`, `references/normandy-4e4k2-visual-hull-poc/`, `references/normandy-4e4a-texturing-research/`, `references/normandy-4e4i-stablegen-run/`, `references/normandy-4e4k1-multiview-prep/`, `references/normandy-5b-ai-paint/` (quando presentes no checkout).

## 7. Espelho Vivo e autonomia estética

### Objetivo e implementação da main

Espaço pessoal sem acesso a projetos vinculados: retrato, observações explicitamente solicitadas, histórico de versões, comparação, geração manual local FLUX.2 Klein e avaliação local Qwen3-VL 2B por Vulkan. Arquivos principais: `src/services/personal-mirror.ts`, `local-mirror-autonomy.ts`, `local-mirror-autonomy-scheduler.ts`, `src-tauri/src/local_image_generator.rs`, `local_vision_model.rs` e componentes de Espelho.

O runtime local é selecionado pelo usuário e validado (hashes/tamanhos/arquivos); saídas são registradas como propostas, sem substituir o retrato automaticamente. Evidências visuais, decisão estruturada, reflexão com modelo pessoal e preferências são categorias distintas. Contexto do Espelho fica no perfil pessoal, não vai para os projetos. O gerador remoto, quando disponível, usa endpoint/catalogação oficial de imagens e não troca de modelo em silêncio.

### Estado, validação e limitações

- A `main` documenta histórico, geração FLUX local manual, avaliação Qwen local e salvaguardas estruturadas. Evidência em README/changelog inclui testes em perfil isolado, propostas e bloqueio de aplicação quando critérios não eram satisfeitos. Isso não prova aplicação autônoma positiva ponta a ponta.
- **Diferença de branch relevante:** `dev/espelho` (`7d9454c`) contém commits adicionais não integrados: memória estruturada de preferências estéticas/evolução, reflexão vinculada a eventos reais, ciclo B3.1 geração de proposta, B3.2 comparação/decisão e B3.3 aplicação/reversão com salvaguardas. O changelog da branch diz que a validação foi por fixtures e que o ciclo positivo completo/inferência real não foi comprovado. Não apresentar isso como funcionalidade da `main`.
- Essa branch está limpa e igual ao remoto, mas fora da ancestralidade da `main`; integração requer revisão/decisão explícita, especialmente por afetar memória pessoal, aplicação automatizada de imagem e configurações.
- Melhorias prioritárias: comparar commits únicos com a `main`; validar autonomia em perfil isolado sem alterar perfil real; comprovar ciclo positivo, rollback, falhas e identificação facial/qualidade; manter inferência paga desligada sem autorização.
- Risco: catálogos/custo declarado não garantem custo externo zero; modelos podem gerar deriva de identidade. Aplicação automática deve permanecer sujeita às confirmações independentes e histórico reversível da branch.

## 8. Referência Visual 2.1, front-end e QA Visual

### Estado da main

`main` contém os modos **Geral**, **Analisar visual** e **Mudar visual**, referências multimodais Objetivo, sessão de staging, preview com captura Playwright, comparação/screenshot real e aprovação manual. Serviços incluem `visual-preview.ts`, `visual-preview-conversation.ts`, `visual-asset-intent.ts`, `opencode-visual-preview` e `src-tauri/src/visual_preview.rs`. Não equivalem ao recurso “Referência Visual 2.1” de reorganizar componentes existentes de acordo com gabarito.

### Estado da branch feature/visual-qa

- Commits exclusivos (`8c3b338` e histórico associado) introduzem `src-tauri/src/visual_qa_capture.rs`, `VisualQaPanel.tsx` e serviço OpenCode para enumerar janelas, autorizar uma janela externa e realizar captura pontual. O backend verifica identidade/contexto de processo/janela e vincula autorização a projeto e sessão; painel rotula captura real e não faz monitoramento contínuo. A funcionalidade está na branch, não na `main`.
- A worktree da branch tem `533dfab` integrando a `main` local até `067fecc`, mas isso não integrou o commit de feature de volta à `main`.
- Há alterações locais não commitadas no backend OpenCode, análise visual, multiview/TRELLIS, chat, tipos e estilos. A worktree também marca o roadmap antigo `docs/Normandy_Visual_QA_Roadmap_v2_Referencia_Visual.md` como deletado, tem o roadmap novo `docs/Normandy_Referencia_Visual_2_1_Roadmap_Corrigido.md` não rastreado e `references/visual-layout/` novo. Preservar exatamente esse estado. O roadmap 2.1 é a especificação atual **naquela worktree**; não foi copiado para `main` nesta auditoria.
- Roadmap 2.1 declara Etapa 1 (auditoria/consolidação) concluída conforme relato; Etapa 2 (interpretar gabarito e mapear para componentes existentes) é a próxima e ainda não implementada. Etapas subsequentes de diagnóstico, patch mínimo de apresentação, preview isolada, comparação visual, aprovação e scan manual permanecem planejadas, salvo atualização verificável no próprio roadmap.

### Riscos e recomendação

Não confundir captura de janela externa com captura web da Prévia Visual, nem screenshot de layout com implementação de reorganização. Requer validação nativa Windows autorizada para captura, privacidade de conteúdo da janela, binding correto de projeto/sessão e comportamento em janela minimizada/fechada. Revisar o delta da branch e roadmap 2.1 antes de propor integração; confirmar aplicação de licença/escopo, testes e preservação de bindings e assets. **Origem:** feature não integrada; somente commit de merge da main está alinhado à referência local.

## 9. Assets, imagens e arquivos

### Objetivo, implementação e dependências

Bibliotecas de Assets do Projeto e pessoais, separadas por escopo, preservam blobs originais fora das worktrees e deduplicam por SHA-256. Serviços TypeScript: `project-assets.ts`, `asset-files.ts`, `attachments.ts`; Rust: `project_assets.rs`; UI em `ProjectAssetsSection`, `Assets` e módulos do Estúdio 3D.

Suporta inventário de tipos comuns (imagens, áudio, vídeo, GLB/GLTF, documentos/dados etc.), validação de MIME/extensão/assinatura/tamanho, miniaturas/prévia suportada pelo browser, anexação do original e cópia explícita para worktree sem sobrescrever. Inventário é descrito como leitura somente; imagem possui fluxo específico de exclusão com prévia de impacto/confirmação e checagem de referências; outros assets podem ser ocultados sem destruir o blob histórico.

### Validação, riscos e trabalho pendente

- README/changelog registram testes direcionados de hashes, importação, inventário e exclusão; exclusão complexa bloqueia se não conseguir transformar referências com segurança. A auditoria não repetiu testes.
- Riscos: limites de tamanho/formatos, symlinks/traversal/TOCTOU, associação à worktree errada, exclusão destrutiva e divergência entre bytes anexados e metadados. Retomar sempre a validação nativa de contenção/hash na operação de escrita/exclusão.
- Evolução em branch `feature/visual-qa` inclui alterações locais não commitadas a Assets; trabalhos adicionais estão também no snapshot detached de release/preview, não integrados. Sua existência não altera a baseline da main.
- Melhorias: completar cobertura de caminhos Windows normalizados, concorrência/alteração de arquivo durante plano e rollback; documentar limites de upload por categoria e retenção por perfil.

## 10. Builds, instaladores, serviços e publicação

### Build e runtime

`package.json` oferece scripts de desenvolvimento, typecheck, Vitest, build, provisionamento OpenCode, diagnóstico de targets, build candidate Desktop 2 e empacotamento MSIX. `tauri.conf.json` define app Windows, runtime v2 como recurso NSIS e hooks de provisionamento. Os targets Rust canônicos são `src-tauri/target/debug` e `release`; `tauri:target-report` é relatório sob demanda e não limpa dados.

O runner `npm run tauri:qa` separa app id/perfil WebView2, servidor Vite, porta CDP loopback e `CARGO_TARGET_DIR`; a configuração de release não é usada para esse smoke. O build NSIS local desta sessão usou target dedicado `src-tauri/target/release-installer-20261121`, preservando `src-tauri/target/debug`, `release` e o target QA.

### Estado comprovado/documentado

- NSIS padrão é configurado para incluir runtime OpenCode v2.2.5 validado e aviso de licença MIT. O README descreve `tauri:desktop2` com identidade/storage separados; `Desktop 2` continua candidato e migração não executada.
- Empacotador MSIX/manifesto está em `scripts/package-msix.mjs` e `packaging/msix/`. O fluxo e a identidade Store estão documentados no README, mas criação/assinatura/instalação/publicação exigem autorização e validação correspondente.
- O MSIX ainda não tem validação completa de execução do OpenCode externo, Job Object, acesso ao projeto e loopback sob pacote assinado; política Smart App Control já bloqueou binário DEV. Isso não pode ser inferido a partir de build local.
- Servidor local do projeto pode executar scripts geridos por worktree com prontidão limitada, logs e Job Object; endereço deve ser localhost e confirmado. Fluxos GitHub de finalizar etapa existem, mas execução real descrita foi simulada.
- Build release local autorizado: `npm run tauri -- build --bundles nsis` passou com `CARGO_TARGET_DIR=src-tauri/target/release-installer-20261121`. `npm run build` validou TypeScript, Vite e isolamento de produção; OpenCode 2.2.5 existente foi validado sem download; Cargo compilou release e o bundler NSIS gerou o executável e o instalador sem instalar. Artefatos: `src-tauri/target/release-installer-20261121/release/normandy-desktop.exe` (29.551.616 bytes) e `src-tauri/target/release-installer-20261121/release/bundle/nsis/Normandy Desktop_0.1.1_x64-setup.exe` (109.289.389 bytes). O instalador não foi instalado/assinado/publicado. A Normandy instalada estava ativa com o identificador/perfil de produção, portanto o executável release não foi lançado em paralelo; smoke real Tauri anterior foi feito pelo perfil QA isolado, não por este binário release.
- Novo build autorizado da worktree `main` após as correções localhost/CMD: `npm run tauri -- build --bundles nsis` com target isolado `src-tauri/target/release-fixes-20261121`. TypeScript/Vite/isolamento de produção passaram, o runtime OpenCode foi validado sem download, Cargo release e NSIS passaram. Arquivos: `src-tauri/target/release-fixes-20261121/release/normandy-desktop.exe` (29.579.264 bytes) e `src-tauri/target/release-fixes-20261121/release/bundle/nsis/Normandy Desktop_0.1.1_x64-setup.exe` (109.278.548 bytes). O executável foi iniciado diretamente e respondeu no Windows com WebView2 `com.normandy.desktop`; não havia descendentes `cmd.exe` nem janela de console visível. A instância de smoke foi fechada normalmente após validação; nenhuma instalação automática ocorreu. Outros processos/servidores permaneceram intactos.
- Atualização do instalador após QA de fechamento/reabertura: build produzido somente da worktree `main` (`067fecc` + deltas locais), em `src-tauri/target/installer-main-20261121`, sem importar branches e sem repetir os 45 testes informados como aprovados. `npm run build` (TypeScript/Vite + isolamento de produção), runtime OpenCode 2.2.5 (hash/assinatura/versão) e Cargo release/NSIS passaram; aviso não fatal de chunk JS >500 kB e warnings Rust preexistentes. Artefatos: `release/normandy-desktop.exe` (29.579.264 bytes, SHA-256 `EAF69840B4C061923BA2F8F71F9E9F318C920FED6A8818C1BF034C7618C17F9E`) e `release/bundle/nsis/Normandy Desktop_0.1.1_x64-setup.exe` (109.289.399 bytes, SHA-256 `600B81B96165E29ACE2D6DCB3561F57ECED74CAC985343177373F8F5C60F0BC7`). Ambos sem assinatura Authenticode; nenhum instalador foi executado. Para o smoke isolado, iniciou-se e fechou-se normalmente um executável release temporário da mesma fonte com identificador exclusivo `com.normandy.desktop.installerqa`; a janela Tauri/WebView abriu, o perfil QA isolado foi criado e o OpenCode iniciado por esse processo terminou no encerramento. O exe smoke/config temporários foram removidos; o executável oficial foi restaurado e seu hash conferido. Sem inferência. Processos Normandy/OpenCode preexistentes permaneceram ativos; o delta local segue não commitado.

### Próximas tarefas e riscos

Priorizar validação de instalação Windows assinada apenas com autorização explícita, confirmar runtime/identidade/storage e isolamento; não instalar/publicar pacote ou migrar dados por inferência. Verificar também licenças de modelos/runtimes 3D antes de distribuição. Relatórios de build e captura não são release nem evidência de publicação.

## 11. UI, denúncias, privacidade e identidade visual

- Chat, Projeto, Sessões, Assets, Modelos 3D, Espelho Vivo e Configurações compõem a navegação registrada no README. Atividades prioriza eventos reais; Tasks evita declarar conclusão sem evidência. Erros/loading/vazio são estados de UI, não resultados de modelo.
- Denúncia voluntária abre rascunho de e-mail revisável; nada é enviado automaticamente e o usuário cola trecho somente após consentimento. O app não confirma envio nem modera denúncias.
- Política e auditoria de privacidade: `POLITICA-DE-PRIVACIDADE.md` e `PRIVACIDADE.md`. A auditoria técnica citada é histórica e assinala fluxo local sem TLS, opener possivelmente amplo e pendências MSIX. Não copiar conclusões históricas como validação atual sem revisão.
- Preservar avatar/referências e identidade azul/ciano; para mudanças visuais no produto, aplicar a exigência de screenshots desktop/mobile estabelecida no `AGENTS.md` principal. Esta tarefa alterou documentação apenas, portanto não gerou screenshots.

## 12. Problemas e prioridades consolidados

1. **Integridade de status:** manter distinção explícita entre HEAD da `main`, delta local da worktree, recursos em branches, experimento, fixture e validação real. A worktree principal estava bastante suja.
2. **Migração OpenCode:** resolver com operador o bloqueio de snapshot e executar o procedimento isolado e depois migração real só após autorização e critérios de rollback; preservar perfis v1/v2 e dados pessoais.
3. **Validação integração:** terminar A→B→A, coordenação/concorrência/reconexão em Tauri real controlado, sem chamadas a modelos não autorizadas.
4. **Branches fora da main:** revisar `dev/espelho` e `feature/visual-qa` em mudanças pequenas, com revisão de segurança e evidência; não fazer merge automático. Em especial, decidir o ciclo B3 do Espelho e roadmap/escopo Visual QA 2.1.
5. **3D multivista e textura:** completar etapas com critério mensurável e revisão humana; não tratar preflight de várias imagens como inferência multivista. Manter candidatos em staging e preservar o GLB aprovado.
6. **Distribuição/segurança:** validar MSIX/NSIS instalado, runtime e capacidades apenas em operação autorizada; reavaliar permissões Tauri e riscos HTTP local.
7. **Assets e destrutividade:** manter planos de impacto, hash, contenção, não sobrescrita e rollback como invariantes; ampliar testes de borda onde mudanças tocarem esses contratos.

## 13. Regra de manutenção contínua — fonte de contexto

1. Antes de tarefa relevante, ler esta memória e os documentos específicos apontados pela seção afetada. Confirmar branch, commit, `git status`, worktree alvo e instruções locais; o documento pode estar desatualizado.
2. Depois de implementação, correção ou decisão arquitetural/produto importante, atualizar **somente seções afetadas**, incluindo propósito, arquivos/serviços, estado implementado, evidência/nível de validação, limites conhecidos, roadmap/próxima tarefa, riscos e branch/origem/integração.
3. Preservar histórico técnico que explica decisões, tentativas reprovadas, rollback e limitações. Não apagar roadmaps específicos nem substituir evidência por resumo otimista; preferir referenciar relatórios existentes.
4. Não declarar concluído com base em types/tests simulados se o requisito é integração real. Identificar explicitamente fixtures, mocks, preview, Tauri, inferência local/remota e versão instalada.
5. Registrar recursos de branches/worktrees como não integrados até confirmar commits na `main`; commits de merge da `main` para uma feature não integram a feature de volta.
6. Ao alterar memória, manter `README.md` e `CHANGELOG.md` alinhados quando a mudança for relevante, sem duplicar cada detalhe do roadmap. Não executar migração, limpeza, release, build demorado ou inferência como consequência da atualização documental.

## 14. Fontes consultadas nesta auditoria

- `AGENTS.md`, `README.md`, `CHANGELOG.md`, `MIGRACAO-OPENCODE-V2.md`, `PRIVACIDADE.md`, `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`.
- `git status`, `git branch --all`, `git worktree list`, `git log` e diferenças de branches em modo leitura.
- README/CHANGELOG e `AGENTS.md` das worktrees acessíveis `dev/3d` e `dev/espelho`; AGENTS/docs/código selecionado e status de `feature/visual-qa`; snapshots detached acessíveis.
- O worktree temporário `C:\Users\Sille\AppData\Local\Temp\opencode\normandy-main-bb6d1ec` foi reportado pelo Git como prunable; a leitura de arquivo foi bloqueada pelo limite de acesso. Nenhuma conclusão dependente de seus arquivos é afirmada.
