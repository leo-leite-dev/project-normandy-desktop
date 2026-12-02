# Correção do gate P0 — viewer e editor de componentes

**Data:** 30/11/2026
**Worktree:** `dev/3d`
**Resultado:** **P0 validado visualmente em Tauri real**
**Escopo P1:** não iniciado

## Causa raiz

O editor `Studio3DComponentEditor` era filho direto da seção `.model3d-workspace__preview`, cujo grid tinha as linhas `auto minmax(0, 1fr) auto`. Com cinco componentes, a terceira linha automática crescia conforme o conteúdo do editor e consumia a altura disponível; a linha flexível do viewport podia colapsar para cerca de 2 px.

## Correção

- Movi o editor para dentro do painel de geometria, que já tem rolagem vertical própria. O conteúdo do editor não participa mais do dimensionamento do preview.
- No painel rolável, defini as linhas automáticas como `max-content`. Assim, o resumo de geometria não encolhe para uma linha mínima e não fica sobreposto pelo editor quando ambos excedem a altura visível.
- Ajustei o editor para a largura menor do painel: formulário de criação em duas colunas e hierarquia/propriedades empilhadas.
- Adicionei teste de regressão da estrutura DOM: o viewer permanece no preview e o editor fica dentro do painel de geometria.

## Validação em Tauri real

Execução Windows na janela Tauri DEV com perfil isolado `com.normandy.desktop.p1-gate-isolated` e GLB de teste contendo cinco nós independentes (carroceria e quatro rodas). A biblioteca do perfil existente `com.normandy.desktop.3d` foi apenas inspecionada anteriormente; nenhum item/Asset preexistente foi alterado.

- **Tamanho do viewer:** após reabrir o processo Tauri, `.model3d-workspace__viewport` mediu aproximadamente **497 × 499 px**; o canvas Three.js mediu **497 × 499 px**, em vez de 2 px.
- **Visibilidade:** carroceria e quatro rodas renderizadas simultaneamente. Captura final após reabertura: [08-p0-final-apos-reabertura-tauri.png](evidencias/08-p0-final-apos-reabertura-tauri.png).
- **Layout corrigido:** [03-p0-corrigido-apos-reabertura-tauri.png](evidencias/03-p0-corrigido-apos-reabertura-tauri.png) registra o viewer em tamanho normal; [05-p0-hierarquia-quatro-rodas-tauri.png](evidencias/05-p0-hierarquia-quatro-rodas-tauri.png) registra a área rolável do painel de geometria.
- **Transformação independente:** no app, selecionei e alterei uma roda por vez, salvei cada estado e comparei as definições antes/depois. Em cada operação, somente a roda selecionada mudou. Evidências individuais:
  - [roda-front-left-transformada-tauri.png](evidencias/roda-front-left-transformada-tauri.png)
  - [roda-front-right-transformada-tauri.png](evidencias/roda-front-right-transformada-tauri.png)
  - [roda-rear-left-transformada-tauri.png](evidencias/roda-rear-left-transformada-tauri.png)
  - [roda-rear-right-transformada-tauri.png](evidencias/roda-rear-right-transformada-tauri.png)
- **Hierarquia, pivôs e transforms:** carroceria raiz, quatro rodas filhas, nós vinculados individualmente, posições locais, quaternion de rotação, pivôs e eixos Z visíveis no editor. Capturas: [07-p0-hierarquia-e-viewer-tauri.png](evidencias/07-p0-hierarquia-e-viewer-tauri.png) e [10-p0-transforms-apos-reabertura-tauri.png](evidencias/10-p0-transforms-apos-reabertura-tauri.png).
- **Editor de pivôs:** [06-p0-pivo-transform-editor-tauri.png](evidencias/06-p0-pivo-transform-editor-tauri.png) mostra os controles locais com o viewer ainda visível.
- **Persistência:** salvei as quatro rodas, encerrei o processo Tauri e abri uma nova instância com o mesmo perfil isolado. Os cinco componentes e transforms foram relidos; viewer e editor mostraram o estado salvo. Capturas: [09-p0-hierarquia-persistida-tauri.png](evidencias/09-p0-hierarquia-persistida-tauri.png) e [08-p0-final-apos-reabertura-tauri.png](evidencias/08-p0-final-apos-reabertura-tauri.png).
- **Regressão de navegação:** alternei Geometria, Refinamento, Materiais e Histórico no app. O viewer permaneceu em 497 × 499 px; o editor de componentes só aparece na aba Geometria.

Capturas anteriores [01](evidencias/01-p0-viewer-inicial-tauri.png) e [02](evidencias/02-p0-transformacoes-independentes-tauri.png) registram o comportamento que motivou esta correção; a captura 02 mostra o defeito de 2 px, não o estado corrigido.

## Testes e builds

- `npm.cmd exec vitest run src/components/Model3DWorkspace.test.tsx src/components/Model3DViewer.components.test.tsx src/components/Studio3DComponentEditor.test.tsx src/services/studio3d-components.test.ts src/services/studio3d-library.test.ts src/services/studio3d-asset-contracts.test.ts` — **6 arquivos e 48 testes passaram**.
- `npm.cmd run typecheck` — **passou**.
- `npm.cmd run build` — **passou**, incluindo `check-production-isolation.mjs` (dois bundles verificados).
- O build de produção emitiu o aviso existente de chunk JavaScript acima de 500 kB; não impediu o build.
- Tauri DEV compilou e abriu. O compilador Rust emitiu três avisos não fatais fora dos arquivos desta correção.

## Arquivos alterados nesta correção

- `src/components/Model3DWorkspace.tsx` — reposicionamento do editor.
- `src/styles/main.scss` — dimensionamento/rolagem do painel e layout responsivo do editor.
- `src/components/Model3DWorkspace.test.tsx` — regressão de posicionamento do editor fora do preview.
- `docs/p1-retomada/relatorio-gate-p0.md` e capturas adicionais em `docs/p1-retomada/evidencias/`.

O overlay Tauri temporário foi removido após a validação. O GLB e o item de demonstração permanecem somente no armazenamento de Assets do perfil isolado de teste (`com.normandy.desktop.p1-gate-isolated`); o perfil pessoal preexistente e outras worktrees não foram alterados. As alterações preexistentes desta worktree foram preservadas. Não houve alterações em `main`, integração Motor Rock, física ou implementação P1.
