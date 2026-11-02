# Changelog

As alterações são registradas por versão. Este arquivo descreve o estado presente no código-fonte; não representa publicação, instalador ou distribuição em loja.

## [0.1.1] - Estado do código-fonte

### Implementado

- Aplicativo desktop Windows com Tauri 2, React, TypeScript strict, Vite e SCSS.
- Inicialização isolada do OpenCode 1.19.4 em loopback, autenticação local e validação do executável no Windows.
- Seleção de projeto, sessões, conversa, anexos de imagem e tratamento de permissões do OpenCode.
- Perfis de projeto e pessoal separados; instruções pessoais e Espelho Vivo com observações, retratos, histórico, comparação e controles de autonomia.
- Denúncia voluntária de respostas com rascunho revisável; envio de e-mail permanece uma ação manual do usuário.

### Limitações conhecidas

- Qwen Image Edit pode constar no registry NVIDIA sem estar na configuração efetiva do perfil. O OpenCode 1.19.4 falha em `/provider` com o override testado para o modelo image-only com limites zero; a Normandy não inventa limites nem o oferece como gerador utilizável.
- A autonomia do Espelho só aceita um gerador NVIDIA conectado, efetivamente configurado, com entradas e saída visuais e custo `0/0` informado pelo catálogo. O custo declarado não verifica cobranças ou termos externos. Nenhuma inferência NVIDIA é confirmada por esses metadados.
- O processo externo do OpenCode precisa estar instalado separadamente. A integração automática cobre a instalação npm global descoberta nos locais suportados.
- A validação de inicialização MSIX assinada, descoberta do OpenCode externo sob identidade MSIX e permissões pós-instalação permanecem pendentes.
- A comunicação do cliente com o servidor OpenCode local usa HTTP em loopback, sem TLS.

### Não incluído nesta versão

- Migração para OpenCode v2.
- Publicação/instalação de MSIX ou NSIS e distribuição pela Microsoft Store.
- Inferência ou geração real de imagem como parte deste changelog.
