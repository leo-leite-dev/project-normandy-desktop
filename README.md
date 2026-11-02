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

## Conectar ao OpenCode

Ao abrir a Normandy, o processo nativo procura a instalação npm global oficial do OpenCode deste usuário (shim `opencode.cmd` e pacote `opencode-ai`), valida o manifesto e a assinatura Authenticode do `opencode.exe`, e inicia diretamente o executável, sem executar o shim, shell, terminal ou PowerShell. A senha temporária forte é gerada em Rust e passada somente no ambiente do processo filho; não aparece em argumentos, frontend ou logs.

O servidor gerenciado usa `127.0.0.1` e uma porta dinâmica escolhida pelo OpenCode. A Normandy não conecta nem envia credenciais a um processo desconhecido na porta 4096: detecta processos chamados `opencode.exe` e ocupação da porta padrão, mostra o aviso e usa seu próprio servidor isolado. Nome de processo ou listener não são tratados como prova de confiança nem reutilizados.

Ao iniciar o servidor, a camada Rust gera uma senha Basic Auth aleatória de 256 bits, entrega-a somente no ambiente do processo OpenCode e guarda a credencial apenas em memória nativa. O frontend não recebe a senha. Health, listagem de sessões e operações da conversa passam pelo cliente Rust com Basic Auth, proxies desativados e redirecionamentos bloqueados.

Selecione a pasta do projeto na Normandy; seu caminho é passado como contexto às requisições de sessão. O servidor usa a configuração, os modelos, as credenciais de provedores e os dados de sessão já administrados pelo OpenCode deste usuário. O Normandy não modifica essas configurações ao iniciar o serviço e não envia prompts automaticamente.

No encerramento da Normandy, somente o processo que ela iniciou e seus descendentes no Windows Job Object são encerrados. O servidor existente de outro aplicativo não é encerrado. O estado é consultado ao abrir a janela e periodicamente; se o processo gerenciado morrer, a interface mostra a desconexão. O reinício ocorre quando o usuário solicita nova verificação, sem retries automáticos agressivos.

## O que está funcional

- Interface em português, adaptável pela largura real da janela: composição lateral em paisagem e pilha vertical em retrato.
- Seleção de pasta via diálogo nativo.
- Verificação de saúde da API OpenCode, consulta de sessões e envio/recebimento de mensagem real em sessão.
- Estados de conexão, carregamento e erros visíveis.
- Painel de atividades vazio quando não há dados reais (sem operações fictícias).
- Denúncia voluntária disponível em respostas da IA, com rascunho de e-mail revisável e inclusão de trecho somente após consentimento e colagem manual.
- Perfil pessoal separado para conversa livre, instruções pessoais e Espelho Vivo, sem acesso aos projetos vinculados.
- Espelho Vivo com retrato, observações visuais explícitas, histórico de versões, comparação e salvaguardas para autonomia estética.

O modo de prévia visual para denúncias usa os parâmetros `visual-test=ai-report` e `report-dialog=1` somente durante desenvolvimento. O build de produção executa `scripts/check-production-isolation.mjs`, que falha se detectar esses marcadores ou a mensagem fictícia nos bundles distribuídos.

### Denunciar uma resposta

Use o ícone de bandeira ao lado de uma resposta da Normandy. Descreva o problema e escolha **Abrir e-mail** para pedir ao Windows que abra um rascunho direcionado a `sillencex@outlook.com`. Nada é enviado automaticamente. A resposta e o restante da conversa não são anexados. Para compartilhar um trecho específico, marque a autorização e cole o trecho manualmente. Revise e envie usando seu próprio cliente de e-mail; o Normandy não recebe confirmação do envio. Se não houver cliente de e-mail configurado, use **Copiar contato** e envie por outro meio.

Para a política 11.16 da Store, declare uso de IA generativa dinâmica nos metadados e no Partner Center. O canal de denúncia do app encaminha voluntariamente o usuário ao contato CypherSoft; monitoração e tratamento das denúncias devem ser feitos pelo responsável fora do aplicativo.

### Espelho Vivo e geração de imagens

O Espelho Vivo mantém o retrato, as observações e as versões no armazenamento local da Normandy. A observação só é enviada quando solicitada pelo usuário e requer que o modelo de conversa pessoal confirme entrada de imagem e saída de texto. A autonomia estética exige seleção explícita e nova validação nativa do gerador NVIDIA: provedor conectado, modelo presente na configuração efetiva do perfil, entrada de texto e imagem, saída de imagem e custo `0/0` declarado pelo catálogo OpenCode. O custo do catálogo não confirma ausência de cobrança ou termos externos.

**Limitação atual do OpenCode 1.19.4:** `qwen/qwen-image-edit` pode aparecer no registry NVIDIA sem estar configurado no perfil pessoal. A Normandy não injeta esse modelo automaticamente nem inventa limites para fazê-lo aparecer. Na configuração testada, adicionar um override com limites `context/output` iguais a zero faz `/provider` falhar por `limit.context` ausente. Portanto, não há geração NVIDIA Qwen confirmada como utilizável pelo perfil padrão; a autonomia fica indisponível até existir um gerador efetivamente configurado que passe todas as validações. Não foram executadas inferências para esta publicação.

O fluxo de autonomia preserva o retrato atual se a geração, comparação ou validação falhar. As propostas só são adotadas após uma decisão comparativa explícita; propostas não escolhidas permanecem no histórico. A funcionalidade não implica disponibilidade, autenticação NVIDIA válida ou inferência bem-sucedida.

### Inicialização e estado desconectado

Se o executável não existir, não tiver o manifesto npm esperado ou a assinatura confiável não validar, a Normandy não o inicia e mostra erro de desconexão. Se o Windows bloquear sua execução, a aplicação não contorna a política.

### Instruções para avaliadores da Microsoft Store

O OpenCode é um pré-requisito instalado separadamente e deve estar instalado para o mesmo usuário do Normandy. Em uma instalação npm compatível, instale o pacote oficial `opencode-ai` globalmente (`npm install --global opencode-ai`) e confirme que `opencode.exe` está presente no pacote global e possui assinatura Authenticode confiável. O Normandy procura o shim/package npm global, mas executa diretamente o `opencode.exe` validado.

Depois de instalar o OpenCode, abra o Normandy e aguarde o estado **OpenCode conectado**. Não inicie `opencode serve` manualmente para esta avaliação: o Normandy cria seu próprio servidor autenticado em loopback e porta dinâmica. Uma instância já aberta não é reutilizada. Selecione uma pasta e verifique o estado e a listagem de sessões. Nenhum prompt de IA é necessário para validar a inicialização; enviar uma mensagem invoca o provedor/modelo configurado no OpenCode e pode consumir quota/créditos.

Se o OpenCode não estiver instalado, estiver fora dos locais descobertos ou a assinatura não for confiável, o Normandy deve permanecer em estado desconectado e exibir erro. O MSIX é `runFullTrust`, mas a descoberta/execução de um binário npm externo ao pacote e a associação do processo a um Job Object ainda precisam ser validadas em uma instalação MSIX assinada antes da certificação final.

## Limitações atuais

- O início automático suporta a instalação npm global `opencode-ai` deste usuário em `%APPDATA%\npm` ou diretórios do `PATH`. Instalações portáteis, outros gerenciadores ou caminhos customizados não são descobertos automaticamente.
- Mensagens e seleção da sessão não persistem ao fechar o app; o histórico é carregado da API quando uma sessão é selecionada. Provedores/modelos ainda não estão expostos na interface.
- O painel de atividades aguarda a integração de eventos de sessão; não representa execução de tarefas.
- A API pode pedir aprovação para ferramentas durante a execução, conforme as políticas do OpenCode.
- O gerador Qwen Image Edit aparece em metadados do registry, mas não está confirmado como modelo configurável/operacional no OpenCode 1.19.4 usado pela integração. Consulte “Espelho Vivo e geração de imagens”.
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
