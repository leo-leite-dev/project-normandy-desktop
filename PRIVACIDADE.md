# Normandy Desktop — auditoria técnica de privacidade

**Revisão histórica do código:** 31 de outubro de 2026
**Escopo histórico:** implementação original integrada ao OpenCode 1.19.4. Esta auditoria não descreve nem certifica a migração atual para v2.2.5; consulte o estado e os limites atualizados em [MIGRACAO-OPENCODE-V2.md](MIGRACAO-OPENCODE-V2.md). Esta revisão não substitui parecer jurídico nem determina a base legal do controlador.

## Dados e processamento na Normandy

- O usuário escolhe uma pasta pelo diálogo nativo do Windows. A Normandy envia o caminho escolhido como parâmetro `directory` às rotas de sessão do servidor OpenCode. O caminho pode conter o nome da conta Windows e nomes de projetos/pastas.
- A Normandy consulta a saúde do servidor, lista até 20 sessões e pode ler mensagens da sessão selecionada. A resposta de mensagens completa é recebida no IPC local; a interface mostra somente partes textuais de mensagens de usuário e assistente.
- O texto digitado é enviado como parte de mensagem à sessão OpenCode escolhida ou a uma nova sessão, quando nenhuma sessão estiver selecionada. Conversas Gerais usam o histórico oficial OpenCode; Mudar visual usa uma sessão OpenCode dedicada ao staging e associa a mensagem ao chat visível pelo ID oficial, sem duplicar o prompt.
- O aplicativo não contém código para ler ou gravar conteúdo de arquivos do projeto. O servidor/agente OpenCode, separado, pode acessar arquivos e ferramentas conforme sua própria configuração, permissões e aprovações.
- Para preservar um envio Mudar visual já aceito, a Normandy grava em `%LOCALAPPDATA%\com.normandy.desktop\visual-previews\.execution-receipts` o texto, IDs de sessão/mensagem/submissão, estado e metadados/rotulagem das referências. Quando uma referência já tem SHA-256, os bytes permanecem em Assets do Projeto; o recibo só contém `dataUrl` se o anexo não tiver Asset. Screenshot, diff e resposta pública ficam no registro da Prévia Visual. O recibo liga essa projeção ao histórico oficial OpenCode da sessão de staging e permite restaurar a conversa após reconexão/reabertura sem reenvio automático.
- Uma senha Basic Auth aleatória de 256 bits é gerada pela camada Rust quando o serviço gerenciado inicia. Ela fica no estado nativo e no ambiente do processo filho OpenCode; não é exposta ao React, não aparece em argumentos de comando e não é gravada pela Normandy em disco ou armazenamento web. É descartada ao encerrar o processo gerenciado/aplicativo.
- A descoberta do OpenCode consulta `APPDATA\npm` e diretórios do `PATH`, verifica o nome/bin declarados em `node_modules\opencode-ai\package.json`, resolve o caminho do executável e verifica Authenticode usando o trust store/cache do Windows antes de iniciar o binário. O shim `opencode.cmd` é detectado, mas nunca executado.
- O processo OpenCode recebe `OPENCODE_SERVER_USERNAME=normandy-desktop` e a senha temporária no ambiente do filho; modelos, credenciais dos provedores e demais configurações continuam sendo lidos pela instalação OpenCode existente. O serviço é iniciado sem terminal em `127.0.0.1` numa porta dinâmica.
- O Tauri/Wry configura o diretório de dados locais do WebView2 com o diretório `app_local_data_dir`, derivado do identificador `com.normandy.desktop`. No Windows não empacotado, a base do Tauri é `%LOCALAPPDATA%\com.normandy.desktop`. WebView2 pode manter cache e estado próprio. O caminho físico/redirecionamento e retenção do perfil numa instalação MSIX ainda precisam ser testados.
- Não há interface específica para apagar recibos e registros locais de Prévia Visual; eles permanecem no diretório local de dados da Normandy para reconstruir tarefas aceitas. Sessões e mensagens OpenCode continuam sob a retenção/exclusão do próprio OpenCode; os registros de Prévia Visual não apagam nem substituem o histórico oficial.
- A denúncia voluntária abre um rascunho `mailto:` somente após solicitação do usuário. O padrão contém a descrição escrita no formulário; um trecho da resposta só é incluído se o usuário marcar consentimento e colar o texto manualmente. Não há envio automático nem confirmação de envio. “Copiar contato” copia apenas `sillencex@outlook.com` para a área de transferência.
- O trecho da resposta não é copiado automaticamente do histórico para o diálogo; a única forma de incluí-lo é o usuário consentir e colar o trecho manualmente. O diálogo não altera mensagens nem sessões.
- O recurso oferece um canal de denúncia ao desenvolvedor para a política 11.16 da Microsoft Store. A triagem e as ações sobre relatos são um procedimento humano do responsável e precisam ser operacionalizados; o aplicativo não faz moderação automática nem rastreia o envio.

## Comunicação e terceiros

- O processo Rust inicia e comunica com seu próprio servidor OpenCode em `127.0.0.1` numa porta dinâmica anunciada pelo processo filho. A porta 4096 não é presumida nem reutilizada.
- **Validação atual do cliente:** aceita HTTP apenas com endereço IP literal loopback, rejeita nomes de host, destinos remotos, caminhos, query, fragmento e credenciais embutidas na URL. A porta é validada pelo parser e a porta zero é recusada. Redirecionamentos e proxies estão desativados.
- O cliente HTTP desativa proxies e não segue nenhum redirecionamento. Respostas 3xx são tratadas como falha HTTP e não originam uma segunda requisição. Não há log de corpo, prompt, token ou senha no código da aplicação.
- A comunicação local é HTTP sem TLS; por isso, outro processo com acesso ao mesmo computador pode potencialmente observar o tráfego local.
- O projeto não contém endpoint de coleta/telemetria operado pela CypherSoft, analytics, SDK de métricas ou upload de diagnóstico da Normandy.
- Para denúncias, a Normandy solicita ao cliente de e-mail local a abertura de um rascunho contendo o assunto, a descrição redigida pelo usuário e, opcionalmente, somente um trecho colado manualmente com autorização explícita. A Normandy não envia a mensagem, não anexa conversa/projeto/arquivos e não sabe se o cliente enviou o rascunho. O cliente de e-mail e o provedor de e-mail processam os dados se o usuário optar por enviar.
- O servidor OpenCode pode enviar prompts, histórico e contexto de arquivos a um provedor externo, conforme provedor/modelo, ferramentas e configuração utilizados. Isso é processamento do OpenCode/provedor e não é determinado pela Normandy. A Normandy não escolhe/exibe ainda todos os provedores e não recebeu confirmação de qual provedor está ativo.
- A documentação oficial descreve `OPENCODE_SERVER_PASSWORD` e `OPENCODE_SERVER_USERNAME` para Basic Auth. A Normandy gera valores temporários próprios para o processo que iniciou e adiciona o cabeçalho Basic somente no cliente HTTP Rust, após autenticação do executável e validação do loopback. Não reutiliza nem se conecta a serviços externos existentes.
- Antes de iniciar, a Normandy verifica se há processo chamado `opencode.exe` ou se a porta padrão 4096 está ocupada; esses sinais servem apenas para avisar. Nenhum processo/listener existente é considerado confiável, conectado ou encerrado. O serviço gerenciado usa um Windows Job Object para encerrar somente o filho iniciado pela Normandy e seus descendentes no encerramento do app.
- A distribuição pela Microsoft Store e componentes Windows/WebView2 podem ter tratamentos próprios da Microsoft, independentes dos endpoints encontrados no código da Normandy.

## Permissões

- Tauri capability `dialog:allow-open`: permite abrir o diálogo de seleção de arquivos/pastas; a interface usa especificamente seleção de pasta.
- `opener:default` também concede abrir URLs HTTP/HTTPS e revelar itens no Explorador. Não foi encontrada chamada a essas funções na interface revisada; a permissão concedida é mais ampla do que o uso atual.
- O manifesto MSIX declara `Windows.FullTrustApplication` e a capacidade restrita `runFullTrust`. A aplicação desktop não está isolada a uma pasta de projeto pelo manifesto; o processo Win32 tem acesso amplo ao sistema sob a conta do usuário.
- A CSP da WebView permite scripts do próprio app e comunicação IPC do Tauri. As requisições OpenCode são realizadas pelo Rust, não por `fetch` do frontend.

## Segurança verificada nesta revisão

- A lista de destinos da integração é limitada a endereços IP loopback literais e porta válida. O servidor automático escolhe porta dinâmica, não reutiliza a porta 4096, e o executável é iniciado diretamente sem PowerShell, shell ou terminal.
- Proxies herdados do ambiente são desativados para o cliente da integração; redirecionamentos automáticos são desativados.
- Credenciais embutidas em URL são rejeitadas. O cabeçalho Basic é construído somente no cliente HTTP Rust, depois da validação loopback; erros de autenticação/conexão não incluem senha, cabeçalho nem corpo/prompt.
- Treze testes Rust locais cobrem validação de destinos/portas, rejeição de credenciais, leitura de saúde/sessões/histórico, envio a sessão local de teste, autenticação ausente/correta/incorreta e usuário customizado, falha de conexão, bypass de proxies, detecção de listener na porta padrão e redirecionamento 307 sem encaminhar a senha ou o corpo. Dois testes opt-in verificam autenticação e ciclo de vida real.
- Testes locais cobrem validação de destinos/portas, Authenticode/discovery no smoke test, autenticação, proxy/redirect, porta padrão ocupada e ciclo de vida. O teste opt-in de processo iniciou a instalação assinada OpenCode 1.19.4, leu saúde e sessões do projeto selecionado, encerrou apenas o filho gerenciado e confirmou que as portas ficaram fechadas. Nenhum prompt foi enviado ao modelo.

## Pendências do responsável antes da publicação

- Confirmar controlador legal, contato de privacidade, endereço e canal para titulares.
- Determinar/documentar a base legal apropriada; este relatório não presume consentimento nem outra base.
- Confirmar política e prazo de retenção/exclusão do OpenCode e de cada provedor habilitado.
- Testar o caminho efetivo do perfil WebView2 e remoção dos dados com o MSIX instalado/desinstalado.
- Avaliar remover/restringir `opener:default`, caso continue sem uso.
- O Basic Auth é enviado em HTTP sem TLS; permanece exposto a processos com capacidade de observar tráfego local, mesmo com destino loopback e redirects/proxies bloqueados.
- A inicialização automática foi exercitada através da camada Rust em teste de processo. A janela Tauri não foi aberta devido ao bloqueio de execução do Smart App Control previamente observado.
- Instalação MSIX assinada, descoberta do OpenCode externo e permissões de processo/Job Object sob identidade MSIX ainda precisam ser confirmadas após a assinatura e instalação autorizadas. O trust check usa cache do Windows e não força consulta de revogação online.
