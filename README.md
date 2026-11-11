# Normandy Desktop

Versão 0.1.1 do aplicativo Windows Normandy, construída com Tauri 2, React, TypeScript strict, Vite e SCSS.

## Requisitos

- Windows 10/11, Rust com target `x86_64-pc-windows-msvc`, Cargo, Microsoft C++ Build Tools, Windows SDK e WebView2 Runtime.
- Node.js 20+ e npm.

## Desenvolvimento

```powershell
npm install
npm run typecheck
npm run build
npm run tauri dev
```

Se `cargo` não estiver no `PATH` da sessão, adicione temporariamente `$env:USERPROFILE\.cargo\bin` ao `PATH` do terminal. O projeto não altera variáveis globais.

O build candidato **Normandy Desktop 2** pode ser preparado com `npm.cmd run tauri:desktop2`. Ele usa identidade/armazenamento próprios e gera NSIS em `src-tauri/target/release/bundle/nsis`; não instala o pacote. Na distribuição Desktop 2, Geral, Analisar visual, Mudar visual e os recursos locais manuais permanecem disponíveis. Somente a Autonomia estética automática do Espelho fica desativada. A migração dos dados existentes precisa ser validada e autorizada separadamente.

### Runtime OpenCode v2.2.5

`npm.cmd run provision:opencode-v2` prepara o runtime Windows x64 em `.opencode-v2.2.5/opencode.exe`, diretório ignorado pelo Git. Se o executável local já passar as validações, o comando o reutiliza sem rede. Se estiver ausente, baixa somente o arquivo oficial `opencode-windows-x64.zip` da release imutável v2.2.5 (`https://github.com/anomalyco/opencode/releases/download/v2.2.5/opencode-windows-x64.zip`), confere o digest SHA-256 do ZIP (`2f3bfd6b3527c60c2a882557b20ddc9ba6bdff4b5a8fe61c853da8fcfb3076e8`) antes de extrair e valida o SHA-256 do executável (`0c346fdaf519d2f23a31d3b6cb9d65e369a72d77cac6f027b5e0a06376ec3a43`), Authenticode e `opencode --version`. O ZIP temporário é removido; DLLs e pesos de modelos não são copiados nem versionados.

Os hooks Tauri executam esse provisionamento automaticamente antes de `tauri dev`, `tauri build` e do build Desktop 2. Uma instalação NSIS inclui o executável validado como recurso e não precisa baixá-lo no primeiro uso. Um build a partir de clone limpo requer acesso HTTPS à release oficial na primeira execução ou um executável v2.2.5 já provisionado no caminho ignorado. `NORMANDY_OPENCODE_V2_EXECUTABLE` continua disponível para selecionar explicitamente um runtime externo; o provisionador não altera essa configuração, perfis, sessões ou dados OpenCode.

## Conectar ao OpenCode

> **Motor atual:** Normandy usa OpenCode v2.2.5 em instâncias gerenciadas separadas para Projeto e Conversa livre. A conversão offline dos perfis v1 existentes deve ser executada pelo procedimento em [MIGRACAO-OPENCODE-V2.md](MIGRACAO-OPENCODE-V2.md), que preserva as origens e arquiva qualquer perfil v2 anterior antes de ativar as cópias validadas.

Ao abrir a Normandy, o processo nativo procura primeiro o OpenCode v2.2.5 empacotado no instalador NSIS e valida assinatura Authenticode, SHA-256 e versão antes de iniciá-lo diretamente, sem shim, shell, terminal, VS Code ou Vite. Também aceita `NORMANDY_OPENCODE_V2_EXECUTABLE` como substituição externa explícita, sujeita às mesmas validações. A senha temporária forte é gerada em Rust e passada somente no ambiente do processo filho; não aparece em argumentos, frontend ou logs. A instalação npm v1 não é usada como motor pelo aplicativo.

O servidor gerenciado usa `127.0.0.1` e uma porta dinâmica escolhida pelo OpenCode. A Normandy não conecta nem envia credenciais a um processo desconhecido na porta 4096: detecta processos chamados `opencode.exe` e ocupação da porta padrão, mostra o aviso e usa seu próprio servidor isolado. Nome de processo ou listener não são tratados como prova de confiança nem reutilizados.

Ao iniciar o servidor, a camada Rust gera uma senha Basic Auth aleatória de 256 bits, entrega-a somente no ambiente do processo OpenCode e guarda a credencial apenas em memória nativa. O frontend não recebe a senha. Health, listagem de sessões e operações da conversa passam pelo cliente Rust com Basic Auth, proxies desativados e redirecionamentos bloqueados.

O servidor do modo Projeto usa um workspace isolado no perfil local da Normandy, não a pasta de usuário do Windows. Se o diretório legado do perfil de Projeto estiver incompleto e contiver somente `tmp`, a Normandy mantém essa árvore intacta e inicializa um perfil irmão `project-clean-v2`; perfis incompletos com outros dados continuam bloqueados para evitar sobrescrita ou migração implícita.

Selecione a pasta do projeto na Normandy; seu caminho é passado como contexto às requisições de sessão. A configuração, os modelos, as credenciais de provedores e as sessões são preservados por perfil. Na primeira utilização após migração, o OpenCode v2 executa sua migração oficial dos dados copiados. Nenhum prompt é enviado automaticamente.

No encerramento da Normandy, somente o processo que ela iniciou e seus descendentes no Windows Job Object são encerrados. O servidor existente de outro aplicativo não é encerrado. O estado é consultado ao abrir a janela e periodicamente; se o processo gerenciado morrer, a interface mostra a desconexão. O reinício ocorre quando o usuário solicita nova verificação, sem retries automáticos agressivos.

## O que está funcional

- Interface em português, adaptável pela largura real da janela: composição lateral em paisagem e pilha vertical em retrato.
- Seleção de pasta via diálogo nativo.
- A navegação contextual reúne **Chat**, **Projeto**, **Sessões**, **Assets**, **Modelos 3D**, **Espelho Vivo** e **Configurações**. Conversa livre destaca a Normandy; o Chat de projeto usa o espaço completo da conversa sem avatar lateral.
- A seção recolhível **Ambiente do Projeto** na aba Projeto inspeciona o repositório com o Git nativo, lista as worktrees (com a pasta principal identificada), mostra branch, alterações e estado do servidor local e permite trocar a worktree ativa; a worktree selecionada passa a ser o diretório de trabalho das sessões OpenCode, enquanto Assets e a raiz validada permanecem no mesmo repositório. Caminhos são normalizados na fronteira de serialização/comparação (sem prefixo verbatim do Windows), a troca é bloqueada durante execução, sessão ativa, prévia pendente ou servidor gerenciado e falhas da inspeção Git aparecem como erro recuperável sem esconder a seção.
- No mesmo painel, o **Servidor local** aceita somente URLs HTTP/HTTPS em loopback sem credenciais, consulta ou fragmento; listeners detectados são oferecidos como origem não verificada até a confirmação do usuário. Scripts da worktree podem ser iniciados em segundo plano sem janela CMD, deduplicados por worktree e encerrados dentro do Job Object da Normandy. A validação localhost tem prazo finito e a interface mantém erros e a saída limitada/redigida do processo. Nenhum outro processo ou projeto é encerrado.
- **Finalizar etapa** revisa a branch/worktree ativa, propõe Conventional Commit e apresenta arquivos incluídos/excluídos e PR aberto para `main` numa confirmação editável. Após confirmação, cria commit apenas dos caminhos selecionados num índice temporário, faz push explícito da branch sem force, aguarda aprovação/checks e solicita merge pela API GitHub; branch `main`, alterações fora do escopo, arquivos ignorados/sensíveis/binários/simbólicos, hooks, filtros Git externos e helpers de credenciais personalizados são bloqueados ou excluídos. A API usa `GH_TOKEN`/`GITHUB_TOKEN` ou `gh auth token`, sem persistência pela Normandy; push usa a autenticação Git existente. Se push falhar, o commit local permanece e o fluxo para. Push/merge podem disparar workflows externos; a interface exige reconhecer esse efeito. O fluxo foi testado somente com operações simuladas, sem commit/push/remoto real.
- **Assets do Projeto** aparece abaixo do Ambiente e do servidor local na aba **Projeto**; a aba lateral **Assets** continua oferecendo a biblioteca completa. Os dois acessos reutilizam a mesma biblioteca privada, preservada byte a byte em `%LOCALAPPDATA%\com.normandy.desktop\project-assets\{project|personal}\{sha256-do-projeto}\`, com originais identificados por SHA-256 e sem gravação automática na pasta do projeto. Para imagens do Projeto, **Excluir** primeiro mostra o plano de impacto; após confirmação, remove o blob e cópias byte-idênticas na worktree ativa, edita usos CSS simples e remove imports/elementos `<img>` estáticos comprovados. CSS composto, carregamento dinâmico e referências de código não transformáveis bloqueiam a operação inteira. Outras worktrees e histórico de conversas permanecem intocados; os demais assets continuam usando a remoção histórica que os oculta sem apagar o blob.
- **Anexo simples** registra imagens em Assets do Projeto no momento da seleção, associadas à raiz validada do repositório, e encaminha os bytes originais ao OpenCode. **Mudar visual** permite escolher por imagem **Referência visual** (somente entrada multimodal) ou **Usar no projeto** (cópia verificada para a worktree ativa); o caminho absoluto, assetId e SHA-256 exatos seguem ao agente. Falha ao resolver a raiz ou copiar bloqueia o envio, sem escolher substitutos.
- A seção **Assets do Projeto** organiza a biblioteca privada e os arquivos existentes nos diretórios de assets da worktree ativa em Imagens, Áudios, Vídeos, Modelos 3D, Documentos e textos, Dados e Outros. Suporta PNG/JPEG/WebP, MP3/WAV/OGG, MP4/WebM, GLB/GLTF, PDF/TXT/MD, CSV/JSON/YAML/TOML e ZIP/BIN, classificando pela extensão e validando MIME, assinatura e tamanho por tipo. Caminhos verbatim do Windows são normalizados antes da comparação de escopo, mantendo a rejeição de caminhos externos; problemas em arquivos individuais são relatados sem ocultar os demais resultados válidos. Imagens mantêm miniaturas; áudio e vídeo podem ser pré-visualizados localmente quando o navegador suporta o formato. O inventário é somente leitura, atualiza ao trocar worktree e agrupa apenas conteúdo com SHA-256 idêntico. **Usar** anexa o original quando cabe nos limites de envio; **Copiar para a worktree** cria o original somente após confirmação, sem sobrescrever arquivos e com caminho/SHA verificados que podem ser inseridos no próximo pedido OpenCode. Imagens mantêm o fluxo existente de exclusão completa; outros tipos só podem ser ocultados da biblioteca, preservando os blobs vinculados ao histórico.
- Assets da biblioteca podem ser reutilizados no chat; o Desktop relê o blob, confere MIME/tamanho/SHA-256 e escopo de perfil/projeto antes de enviar. Na Prévia Visual, código e assets finais são capturados juntos em staging e só aplicados após screenshot real/diff aprovado.
- Verificação de saúde da API OpenCode, consulta de sessões e envio/recebimento de mensagem real em sessão.
- Estados de conexão, carregamento e erros visíveis.
- Catálogo de provedores inclui integrações OpenAI com métodos de autenticação registrados pelo OpenCode, mesmo quando ainda não há modelos de conversa configurados; credenciais continuam isoladas por perfil.
- Painel de atividades vazio quando não há dados reais (sem operações fictícias).
- Painel **Progresso da Tarefa** inicia um plano local a partir de listas/sequências explícitas da mensagem ou de uma etapa genérica mínima; reconcilia propostas e atualizações `todowrite`, eventos/resultados de ferramentas e evidência explícita do relatório final. Ao terminar sem comprovação individual, encerra etapas ativas como **Sem confirmação** em vez de deixá-las executando ou marcar todas como concluídas.
- Painel de atividades com eventos reais, estado SSE/servidor, último evento recebido, duração das ferramentas e detalhes técnicos separados da conversa. A espera da execução usa o encerramento real do OpenCode, sem limite local fixo de cinco minutos.
- Atividades prioriza o monitor ao vivo de ferramentas, arquivos, comandos, erros e permissões recebidos do fluxo SSE OpenCode; mostra a tarefa/operação atual, conexão e último evento, com detalhes expansíveis e reconexão manual. Conclusões e operações históricas continuam disponíveis e associadas à sessão/worktree, sem histórico paralelo ou resumo por IA.
- Após falha/interrupção, a continuação é preparada somente após consultar o estado ativo da sessão; o usuário revisa e envia um novo prompt, sem replay automático do prompt/comandos anteriores.
- Denúncia voluntária disponível em respostas da IA, com rascunho de e-mail revisável e inclusão de trecho somente após consentimento e colagem manual.
- Perfil pessoal separado para conversa livre, instruções pessoais e Espelho Vivo, sem acesso aos projetos vinculados.
- Espelho Vivo com retrato, observações visuais explícitas, histórico de versões, comparação, gerador FLUX.2 Klein local manual, avaliação visual local com Qwen3-VL 2B e salvaguardas separadas para autonomia estética.

O modo de prévia visual para denúncias usa os parâmetros `visual-test=ai-report` e `report-dialog=1` somente durante desenvolvimento. O build de produção executa `scripts/check-production-isolation.mjs`, que falha se detectar esses marcadores ou a mensagem fictícia nos bundles distribuídos.

### Denunciar uma resposta

Use o ícone de bandeira ao lado de uma resposta da Normandy. Descreva o problema e escolha **Abrir e-mail** para pedir ao Windows que abra um rascunho direcionado a `sillencex@outlook.com`. Nada é enviado automaticamente. A resposta e o restante da conversa não são anexados. Para compartilhar um trecho específico, marque a autorização e cole o trecho manualmente. Revise e envie usando seu próprio cliente de e-mail; o Normandy não recebe confirmação do envio. Se não houver cliente de e-mail configurado, use **Copiar contato** e envie por outro meio.

Para a política 11.16 da Store, declare uso de IA generativa dinâmica nos metadados e no Partner Center. O canal de denúncia do app encaminha voluntariamente o usuário ao contato CypherSoft; monitoração e tratamento das denúncias devem ser feitos pelo responsável fora do aplicativo.

### Espelho Vivo e geração de imagens

O Espelho Vivo mantém o retrato, as observações e as versões no armazenamento local da Normandy. A observação só é enviada quando solicitada pelo usuário e requer que o modelo de conversa pessoal confirme entrada de imagem e saída de texto. A geração manual também pode usar o ambiente Windows FLUX.2 Klein 4B já instalado pelo usuário: selecione `sd-cli.exe` do stable-diffusion.cpp/Vulkan e a Normandy valida o executável, as DLLs Vulkan e os três pesos existentes em `models`. A edição usa o retrato oficial original como âncora facial fixa e o retrato atual como referência de composição, executa localmente em `Vulkan0` e arquiva o PNG no histórico como **Gerado, não escolhido**; não substitui o retrato nem habilita autonomia. O caminho do executável e seu SHA-256 ficam na configuração local do perfil pessoal (`personal/mirror/local-generator.json`); os pesos não são copiados nem baixados pelo aplicativo. Uma trava nativa impede gerações de imagem concorrentes dentro da Normandy.

A avaliação visual também pode rodar localmente com o ambiente Qwen3-VL 2B já instalado pelo usuário: selecione `llama-mtmd-cli.exe` do llama.cpp e a Normandy valida o executável, as DLLs, o modelo GGUF e o projector por tamanho antes de aceitar a configuração. As ações **Analisar retrato local** e a avaliação da comparação executam inferência em `Vulkan0` sob a mesma trava nativa das gerações, exibem progresso real e solicitam saída JSON constrangida pelo `--json-schema-file` do llama.cpp. A análise tem enum de decisão e um campo curto `changesToTry`, usado apenas quando a decisão é experimentar; a comparação só aceita os três campos enuméricos de decisão, sem texto livre que possa contradizê-los. O backend valida campos e enums sem fallback para texto livre e executa em temperatura zero para reduzir variação. Na comparação do Modo 3, Qwen recebe o retrato oficial-âncora, o atual e a proposta; a aplicação automática exige recomendação explícita pela proposta e confirmações explícitas de identidade visual e estilo fotorrealista. Campos ausentes, inválidos, contraditórios ou não confirmados preservam a versão atual e deixam a proposta no histórico. A interface apresenta um relatório textual canônico derivado dos campos validados, e qualquer aviso não fatal do template multimodal é exibido. A avaliação manual não substitui o retrato, não aplica propostas e não altera a autonomia. O caminho e o SHA-256 do executável ficam em `personal/mirror/local-vision-model.json`; os pesos permanecem no ambiente do usuário.

Cada avaliação local mantém separadamente a evidência visual descritiva retornada pelo Qwen e sua recomendação estruturada; versões antigas sem evidência continuam válidas e não ganham observações retroativas. Após uma avaliação, **Formular reflexão estética** permite pedir ao modelo de conversa pessoal selecionado uma reflexão em primeira pessoa baseada nesses registros e na `PERSONALITY.md`. A resposta só é anexada à avaliação depois de confirmada como mensagem real da Conversa livre; ela não substitui o relatório Qwen, não envia imagens nem altera o retrato. Essa ação é explícita, pode consumir a cota do modelo pessoal, e não é executada automaticamente pela autonomia local. O contexto do Espelho é lido do perfil pessoal em cada envio da Conversa livre, não é copiado para projetos e não cria uma segunda memória.

No perfil **Projeto**, o mesmo executável/modelo também oferece **Analisar com Qwen local** para imagens anexadas, comparações Atual/Objetivo e screenshots reais da Prévia Visual. O relatório fica salvo por projeto, sessão e ID da análise, sem persistir outra cópia das imagens. Ao enviá-lo ao agente, o backend nativo confere novamente os hashes e os papéis das imagens e inclui o relatório no pedido OpenCode com seu ID; o histórico registra os IDs da mensagem recebida e da resposta e indica se a resposta citou o ID da análise. Essa menção é evidência verificável de resposta ao contexto, não garantia de uso semântico; revise a resposta pública. O Qwen não lê instruções pessoais nem memória do Espelho. Este caminho executa somente inferência local Vulkan; o envio subsequente ao agente usa o modelo explicitamente selecionado no OpenCode. A análise só é concluída e salva se o runtime registrar no log a codificação das imagens no projector multimodal (mtmd); a interface mostra essa evidência de visão junto ao relatório, o estado de cada anexo (analisado ou falha) e o asset reutilizado da biblioteca como arquivo exato.

A Normandy Programadora oferece três modos explícitos: **Geral**, **Analisar visual** e **Mudar visual**. Analisar visual salva imagens novas em Assets do Projeto com deduplicação por SHA-256, permite reutilizar assets existentes e as envia no fluxo normal do chat como conteúdo `data:image/...;base64,...` ao modelo selecionado. O modo orienta o agente a responder sem implementar alterações e não aciona a Prévia Visual; imagens sem capacidade confirmada pelo catálogo são bloqueadas. Mensagens de análise oferecem **Usar no Mudar visual**, recuperando os mesmos bytes originais do asset.

No modo **Mudar visual**, o compositor troca as abas genéricas por um card único **OBJETIVO — Como quero que fique**; não exige imagem Atual. O card aceita até cinco imagens, no máximo 5 MiB por imagem e 8 MiB no total, por seleção múltipla, arrastar/soltar, Ctrl+V ou **Usar** em Assets do Projeto. Novas imagens são salvas na biblioteca com deduplicação por SHA-256; miniaturas podem ser ampliadas/removidas e recebem rótulos opcionais de até 40 caracteres. Limites e falhas são informados sem descartar o restante da seleção silenciosamente. As referências são encaminhadas, na ordem, como entradas multimodais individuais com seus rótulos e aparecem lado a lado com a screenshot real. Permanecem vinculadas aos ajustes da mesma tarefa e às mensagens correspondentes; não são reaproveitadas automaticamente em novas tarefas. São descartadas do rascunho após aceite, aprovação/aplicação ou início de conversa Geral, enquanto o histórico mantém as referências da mensagem. Após o aceite pelo OpenCode, um recibo local associa sessão/mensagem de execução, texto e metadados das referências à conversa; imagens com SHA-256 são recuperadas de Assets e bytes só ficam no recibo quando não há asset. Isso permite reconstruir mensagens e estado após reabrir a sessão sem reenviar o prompt. A rota/página precisa estar clara antes de iniciar o agente. O modelo explicitamente selecionado precisa confirmar suporte a imagens; não há fallback. Uma resposta textual do agente aparece no chat mesmo quando a captura falha, e a aplicação continua dependendo do botão manual de aprovação. Os testes cobrem seleção, assets, transporte, persistência e staging com fixtures; a inferência com o modelo principal ainda requer validação real autorizada.

A screenshot da Prévia Visual usa um servidor localhost já verificado somente quando o conteúdo servido corresponde ao staging isolado. Caso contrário, detecta o package manager e script do staging pelo mecanismo do Ambiente do Projeto, iniciando o servidor nessa cópia para não aprovar uma captura desatualizada da worktree. Para identificar a página, informe uma rota explícita como `/dashboard/login`; se ela faltar, é possível preenchê-la no retry. O capturador reporta o diagnóstico real do processo e mantém o staging para repetir a screenshot sem reenviar prompt. Se uma autenticação for exigida, **Autenticar e capturar** abre um navegador temporário para login manual; a Normandy não lê nem persiste essas credenciais.

Após uma falha de captura, **Tentar screenshot novamente** usa a rota digitada e revalida se a execução anterior continua ativa antes de iniciar somente a captura. **Pedir ajustes** preserva o staging e o rascunho; **Aplicar mudanças** fica desabilitado até haver screenshot real e alterações verificáveis. Controles bloqueados informam o motivo; zoom só fica disponível para screenshot real.

O gerador remoto continua separado: usa o endpoint nativo de imagens do OpenCode v2.2.5 e a lista de modelos `image`, sem usar um modelo de conversa como gerador ou fazer fallback automático. A autonomia exige seleção explícita e nova validação do gerador NVIDIA conectado, habilitado, com entrada de texto e imagem, saída de imagem e todas as faixas de custo `0/0` reportadas pelo catálogo. Qwen Image Edit é priorizado quando aparece com esses requisitos. Custo ausente, não-zero ou resposta incompatível bloqueia a geração remota. O custo do catálogo não confirma ausência de cobrança ou termos externos.

Ao abrir o Espelho, a Normandy atualiza o diagnóstico pela instância pessoal autenticada e mostra se `qwen/qwen-image-edit` foi retornado, suas modalidades e o estado do custo. Se o endpoint não retornar o modelo, a Normandy informa essa ausência sem presumir se a causa é registry, configuração ou desativação.

**Limite de catálogo remoto:** modelos de imagem não são modelos de conversa. O gerador remoto só fica disponível se o OpenCode v2.2.5 o listar como modelo NVIDIA de imagem e confirmar capacidades e custo zero; não se injeta modelo nem se infere compatibilidade a partir do nome. A geração FLUX local foi exercitada pela interface de uma janela Tauri de desenvolvimento com perfil de teste isolado; isso não constitui validação de release/instalador.

O fluxo de autonomia preserva o retrato atual se a geração, comparação ou validação falhar. As propostas só são adotadas após uma decisão comparativa explícita; propostas não escolhidas permanecem no histórico. A funcionalidade não implica disponibilidade, autenticação NVIDIA válida ou inferência bem-sucedida.

### Inicialização e estado desconectado

Se o runtime empacotado não existir e nenhum executável externo explicitamente configurado estiver disponível, ou se a assinatura/hash/versão não validar, a Normandy não inicia o processo e mostra erro de desconexão. Se o Windows bloquear sua execução, a aplicação não contorna a política.

### Instruções para avaliadores da Microsoft Store

O instalador NSIS do Normandy Desktop inclui o runtime oficial OpenCode v2.2.5 e o aviso de licença MIT; a localização e integridade são validadas pelo processo nativo. A Normandy não descobre nem executa a instalação npm v1 como fallback. O pacote MSIX continua usando o runtime externo documentado em `MIGRACAO-OPENCODE-V2.md` e requer validação específica.

Abra o Normandy e aguarde o estado **OpenCode conectado**. Não inicie `opencode serve` manualmente para esta avaliação: a Normandy cria seus próprios servidores autenticados em loopback e portas dinâmicas para os dois modos. Verifique o estado e a listagem de sessões; nenhum prompt é necessário para validar inicialização e catálogo. Enviar uma mensagem invoca o provedor/modelo escolhido e pode consumir quota/créditos.

Se o runtime v2.2.5 não estiver disponível ou a assinatura/hash não validar, a Normandy permanece desconectada e exibe erro. A inicialização e o encerramento dos processos v2 devem ser validados numa instalação MSIX assinada antes de uma certificação final.

## Limitações atuais

- O instalador NSIS inclui o binário OpenCode v2.2.5; outras formas de distribuição, como MSIX, ainda dependem do runtime externo suportado ou da configuração explícita de `NORMANDY_OPENCODE_V2_EXECUTABLE`.
- A validação de migração offline verifica cópias, estado da migração oficial, sessões e catálogo, mas não executa inferências; autenticação configurada não comprova uma inferência bem-sucedida.
- Deltas SSE de uma execução, anexos enviados a um modelo e permissões pendentes exigem uma execução real; permanecem sem validação sem inferência autorizada.
- A API pode pedir aprovação para ferramentas durante a execução, conforme as políticas do OpenCode.
- O servidor usa HTTP sem TLS no loopback. Outros processos locais com privilégios equivalentes podem potencialmente observar o tráfego.

## Imagens oficiais

O avatar exibido e o ícone Windows são derivados de `references/normandy-avatar.png`. As referências paisagem e retrato guiam a composição visual; não são apresentadas como capturas do aplicativo.

## Privacidade

- [Política de Privacidade pública](POLITICA-DE-PRIVACIDADE.md)
- [Auditoria técnica de privacidade](PRIVACIDADE.md)

## Preparação Microsoft Store (MSIX)

A identidade reservada no Partner Center é `CypherSoft.NormandyDesktop`, Publisher `CN=14940979-2DF1-404A-96CB-3F8790C6DC66`, Publisher display name `CypherSoft` e Store ID `9N39TWWWZKL9`. O identificador interno Tauri (`com.normandy.desktop`) permanece independente e inalterado.

O manifesto e o empacotador estão em `packaging/msix/Package.appxmanifest` e `scripts/package-msix.mjs`. Para atualizar:

1. Incremente `version` em `package.json`, `src-tauri/Cargo.toml` e `src-tauri/tauri.conf.json`; atualize também `Identity Version` no manifesto no formato de quatro componentes (`major.minor.patch.revision`), sempre crescente para atualizações da Store.
2. Instale Windows 11, Node/npm, Rust MSVC, Visual Studio C++ Build Tools, WebView2 e Windows SDK com MakeAppx.
3. Gere os logos a partir do avatar oficial: `npm run msix:assets` (requer Python Launcher e Pillow).
4. Gere um pacote sem assinatura para validação/submissão: `npm run pack:msix` (x64) ou `npm run pack:msix -- -Architecture arm64` após instalar o target Rust e toolchain MSVC correspondentes. O empacotador grava `ProcessorArchitecture` no manifesto staged de acordo com o alvo.
5. Revise o MSIX no Partner Center da listagem `9N39TWWWZKL9`. A Microsoft executa validações e assinatura para distribuição pela Store; este projeto não publica nem instala o pacote.

O build cria `artifacts/msix/NormandyDesktop-x64.msix`, não assinado. Não use certificados de desenvolvimento ou `winapp cert generate` nesta máquina. O WinApp CLI não estava instalado durante a preparação; foi usado o MakeAppx do Windows SDK, equivalente para criar um MSIX sem assinatura. O WinApp CLI oficial continua opcional para execução de pacote loose com identidade e pode ser instalado conforme o [guia oficial Tauri](https://learn.microsoft.com/en-us/windows/apps/dev-tools/winapp-cli/guides/tauri). A geração de assets foi executada com o Python Launcher e Pillow já disponíveis; não adiciona dependências npm.

### Compatibilidade e limitações de empacotamento

- O manifesto usa `Windows.FullTrustApplication`, necessário ao executável desktop Tauri, e somente a capacidade restrita `runFullTrust`. Não adiciona capacidades amplas de arquivos/internet; escolha de projeto continua pelo diálogo nativo.
- No MSIX, o OpenCode continua uma instalação externa por usuário em `%APPDATA%\npm`, descoberta e validada em runtime. O processo desktop precisa poder iniciar esse executável assinado e atribuí-lo a um Windows Job Object. Acesso a esse executável externo e atribuição ao Job Object ainda precisam ser testados numa instalação MSIX assinada.
- Aplicativos desktop full-trust dentro de MSIX podem acessar arquivos locais selecionados pelo usuário e chamar o servidor loopback local. Acesso a projetos e loopback continuam pendentes de verificação instalada/certificação da Store.
- A política Smart App Control bloqueou anteriormente o executável de desenvolvimento. Não instalamos certificado nem tentamos executar o MSIX sem assinatura confiável. A instalação local e o teste pós-instalação aguardam a assinatura confiável disponibilizada pelo fluxo da Store.
- WinApp CLI `pack` no guia assina usando certificado. Não foi executado porque não há CLI instalado e certificados autoassinados estão expressamente fora do escopo.
