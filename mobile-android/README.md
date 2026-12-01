# Normandy Mobile Android

Cliente Android isolado; a interface Normandy Mobile é compilada em `dist/` e empacotada pelo Capacitor no APK. A página `/pair` da Normandy Desktop é usada somente como fonte do convite/backend HTTPS, não como tela principal.

## Decisão técnica

Este cliente usa Capacitor para empacotar a interface TypeScript local. Um plugin Android próprio acessa somente endpoints allowlisted do Mobile Bridge por HTTPS nativo, sem CORS amplo e sem expor token à UI. O Desktop continua sendo autoridade para pareamento, catálogo, contexto, transporte autenticado e OpenCode. O app não instala servidor ou agente alternativo nem acessa dados locais do Desktop.

O código exige domínio Tailscale `.ts.net` HTTPS no convite. O plugin faz pareamento com o código de uso único, mantém o token em armazenamento cifrado AES-GCM com chave Android Keystore e envia chamadas autenticadas por `Authorization: Bearer` sobre HTTPS nativo. Rejeita redirects e limita tempo/tamanho das respostas. O token não fica em `localStorage`, armazenamento web ou bundle. A sessão pode ser esquecida localmente; revogação do dispositivo é feita no Desktop.

O tag Logcat `NormandyBridge` registra somente a rota lógica (`health`/`catalog`/etc.), etapa, classe simples da exceção e status HTTP; nunca registra hostname, URL, headers, token, fragmento do convite ou corpo da resposta.

## Estrutura de navegação pretendida

- Inbox local: conversas reais agrupadas pelo projeto e worktree.
- Destino da conversa: identidade composta `ProjectId + WorktreeId + SessionId`.
- Alternar worktree/sessão envia a seleção do dispositivo ao endpoint existente do Mobile Bridge; não altera a seleção visual do Desktop.
- Nenhum registro é exibido antes de receber e validar `/v1/catalog`. Lista vazia, sessão ausente ou indisponibilidade têm estados explícitos; não há conversas demonstrativas.
- O shell desta etapa mostra destino ativo e navega pelo catálogo; composição/envio de mensagens permanece fora desta etapa. Nenhum estado do AI Orchestrator é copiado ou retomado pelo app.

O botão **Escanear QR Code** usa o plugin oficial `@capacitor/barcode-scanner` 2.2.6, compatível com Capacitor 7, câmera traseira e QR Code. O Android apresenta o fluxo nativo de permissão; cancelamento e negação mantêm a alternativa manual disponível. O conteúdo lido passa pela mesma validação HTTPS Tailscale e pelo mesmo pareamento nativo cifrado do link colado. O mínimo Android foi elevado para API 26, exigido pelo scanner.

## Preparação local (ainda não executada)

Requisitos: Node/npm, Android Studio + Android SDK, Java compatível com Capacitor e uma origem Tailscale HTTPS do Mobile Bridge ativa.

```powershell
cd mobile-android
npm install
npm run build
npm run typecheck
npm test
npm run android:add
npm run android:sync
npm run android:open
```

O APK de debug validado nesta etapa é gerado em `android/app/build/outputs/apk/debug/app-debug.apk` após `npm run build`, `npx cap sync android` e `android/gradlew.bat :app:assembleDebug`. O APK de produção exige assinatura local separada; nenhum keystore, URL ou credencial deve ser versionado. A leitura/permissão em dispositivo físico deve ser testada à parte se a instalação no aparelho não tiver sido autorizada.
