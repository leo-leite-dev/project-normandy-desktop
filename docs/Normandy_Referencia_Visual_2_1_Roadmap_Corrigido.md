# NORMANDY DESKTOP — REFERÊNCIA VISUAL 2.1
## Roadmap de implementação — Ajuste de componentes existentes por gabarito visual

**Projeto:** Normandy Desktop
**Recurso a aprimorar:** **Mudar visual → Referência visual**
**Estratégia escolhida:** **B — Fidelidade visual máxima**, aplicada **à organização dos componentes que já existem na tela**
**Versão:** 2.1 — correção de interpretação do escopo, 19/11/2026
**Prioridade:** reposicionar, dimensionar, alinhar e, quando necessário, ajustar a apresentação dos componentes atuais conforme a imagem de referência
**Regra de preservação:** manter os dados, textos, assets, bindings, estados, interações e lógica reais do projeto
**Estado de desenvolvimento:** Etapas 1 e 2 concluídas no escopo de interpretação visual/mapa; Etapa 3 parcialmente implementada e validada com associação de fonte, DOM/rota local e IPC Tauri em fixtures Gitless. A associação permanece heurística e a validação em projeto real e cobertura sintática ampla continuam pendentes.
**Worktree de desenvolvimento:** `feature/visual-qa` — integração da `main` registrada no commit `533dfab`
**Documento anterior:** `Normandy_Visual_QA_Roadmap_v2_Referencia_Visual.md` — manter para histórico; **este documento 2.1 é a especificação prioritária**.

---

## 1. Objetivo correto, sem ambiguidades

> **O usuário fornece uma imagem como GABARITO VISUAL da disposição que deseja para os componentes JÁ EXISTENTES na interface. A Normandy deve identificar os elementos reais da tela atual, associá-los às regiões correspondentes da imagem e ajustar sua apresentação no código existente com a maior fidelidade visual viável. A imagem NÃO fornece dados a serem copiados, nem autoriza trocar, recriar ou substituir componentes, textos, imagens, assets ou funcionalidades do projeto.**

**Forma resumida:** a imagem diz **ONDE e COMO apresentar** os elementos existentes; **a tela/projeto atual diz QUAIS elementos existem, QUAIS conteúdos exibem e COMO funcionam**.

### Decisões de produto

1. Aperfeiçoar **Mudar visual → Referência visual**; **não construir um editor de telas novo**.
2. Escolher **Fidelidade Visual Máxima (B)**, mas com **preservação da estrutura funcional existente**.
3. **Não reproduzir a imagem como uma tela nova**. Reorganizar o que já existe na tela selecionada.
4. **Não substituir textos fictícios da imagem por textos reais** como uma operação de migração de conteúdo. Os dados reais **já estão na tela**; devem permanecer vinculados às mesmas fontes e aparecer nas posições determinadas pelo gabarito.
5. **Não copiar** para o projeto nomes, números, retratos, ícones ou descrições ilustrativos da imagem.
6. **Não substituir** imagens, personagens, ícones, molduras, componentes ou arquivos do projeto por elementos da referência. Se o usuário pedir expressamente uma substituição visual, tratar como autorização específica e separada.
7. **Não criar componentes novos ou apagar existentes** por conta própria para completar uma referência. Se faltar um elemento, registrar a diferença e pedir orientação ou autorização específica.
8. **Não mudar a lógica**: eventos, navegação, bindings, estados, comportamento dinâmico, seleção, armazenamento de dados e responsividade devem continuar funcionando.
9. **Preservar integralmente “Usar no projeto”**, que é outro fluxo: lá a imagem enviada é um asset literal para incorporação.
10. **Abandonar como prioridade a QA com compartilhamento/monitoramento contínuo da tela.** Preservar o código experimental anterior, mas não depender dele. A QA será usada para conferir o resultado renderizado e, futuramente, em **Scan Manual**.
11. **Manter o recurso independente do projeto analisado.** Referência visual, inventário, mapa de componentes e futuros ajustes automáticos devem ser reutilizáveis em todos os projetos compatíveis abertos na Normandy Desktop; não codificar nomes, entidades, rotas, assets, conteúdo ou regras visuais de um projeto de teste no mecanismo geral.

### Princípio transversal: neutralidade de projeto

- O contexto explícito selecionado pelo usuário (projeto, worktree, sessão e tela/rota) delimita cada análise, mas a lógica de interpretação e associação não depende de um projeto, jogo, framework, personagem ou domínio específico.
- O sistema deve identificar componentes a partir da tela e do projeto efetivamente selecionados, e adaptar a inspeção à tecnologia compatível disponível. Não deve assumir que todo projeto tem pilotos, estatísticas, painéis, botões ou qualquer entidade exemplificada abaixo.
- A imagem Objetivo orienta apenas a apresentação dos elementos existentes. Comparação e futuros ajustes automáticos preservam, em cada projeto, seus dados, textos, assets, bindings, eventos, navegação e comportamentos reais.
- Casos RIFFSHOT RACING neste documento são fixtures de teste para verificar um cenário concreto; não constituem dependência, template obrigatório, vocabulário fixo, conjunto de regras nem caminho especial de execução.

### O que pode e o que não pode mudar

| Permitido no modo Referência visual | Proibido sem autorização específica |
|---|---|
| Reposicionar blocos e componentes existentes | Recriar toda a tela ou construir um layout paralelo |
| Ajustar largura, altura, margens, padding, gaps e alinhamentos | Trocar nomes, textos, números ou fontes de dados reais |
| Ajustar escala, enquadramento e posição **de exibição** de assets existentes | Substituir os arquivos originais dos assets por imagens da referência |
| Ajustar tipografia, bordas, cores e efeitos **quando fizerem parte do pedido de fidelidade** | Alterar lógica, handlers, rotas ou comportamento de seleção |
| Corrigir cortes, sobreposições não intencionais e responsividade | Introduzir conteúdo fictício, placeholders fixos ou novas informações |
| Modificar somente os estilos/estrutura de apresentação necessários | Apagar componentes existentes apenas porque não aparecem no mockup |

**Regra de decisão:** uma imagem de referência, sozinha, **não autoriza remoção, criação nem substituição de conteúdo ou assets**. Quando isso for indispensável para alcançar o mockup, a Normandy apresenta a divergência e separa o pedido de aprovação correspondente, em vez de improvisar.

---

## 2. Caso de teste exemplificativo: RIFFSHOT RACING (não é dependência)

Este caso serve somente como fixture demonstrativa/teste. O mecanismo geral não pode conter regras especiais para RIFFSHOT RACING, pilotos ou os componentes citados; deve aplicar os mesmos contratos neutros a qualquer projeto compatível.

### Situação inicial

Na tela real de seleção de pilotos já existem:

- Campo que mostra o **nome verdadeiro do piloto atualmente selecionado**.
- **Retrato real** desse piloto, vindo do asset que o jogo já usa.
- Campos de **estatísticas e descrição reais**, com seus bindings atuais.
- Molduras, botões, efeitos, outros painéis e lógica de seleção já implementados.

### Referência enviada

Uma imagem ilustrativa coloca um texto **“NOME DO PILOTO”** na parte superior direita, um retrato de exemplo à esquerda, estatísticas de exemplo abaixo e botões em posições específicas.

### Resultado exigido

- A Normandy identifica o **componente de nome que já existe**, e move **esse componente** para a região superior direita, com o tamanho/alinhamento apropriados.
- O retrato existente continua usando **o mesmo asset e a mesma lógica de troca de piloto**, mas seu componente passa a ocupar a posição indicada no gabarito.
- As estatísticas verdadeiras continuam com **os mesmos valores e bindings**; apenas sua posição e apresentação se ajustam à referência.
- Os botões atuais continuam acionando as **mesmas funções**, agora nas posições indicadas.
- Os componentes não mencionados permanecem preservados; nada é removido por ausência na referência.

### Exemplos de erro que NÃO aceitamos

- Inserir o texto literal `NOME DO PILOTO` no jogo.
- Fazer um sistema novo para substituir o componente de nome existente.
- Copiar a pessoa/veículo ilustrativo da referência por cima do retrato real.
- Alterar estatísticas ou substituir valores dinâmicos por números do mockup.
- Recriar toda a página em HTML/React do zero só para ficar parecida.
- Colocar o screenshot da referência como fundo ou camada estática para simular fidelidade.
- Preservar o conteúdo, mas posicioná-lo apenas “mais ou menos parecido”, sem comparação real.

**Teste desta fixture:** após a alteração, mudar o piloto selecionado deve continuar atualizando automaticamente nome, retrato e estatísticas, **sem deslocar ou quebrar o layout**. Em outros projetos, os testes devem verificar os dados e comportamentos dinâmicos que realmente existirem, sem exigir entidades específicas do RIFFSHOT.

---

## 3. Experiência desejada do usuário

1. O usuário abre **Mudar visual → Referência visual**, envia uma imagem e define a tela-alvo (apenas se o contexto não permitir identificá-la com segurança).
2. A Normandy analisa **a tela ATUAL do projeto** e inventaria os componentes reais existentes, posições atuais, dados e comportamentos vinculados.
3. Interpreta a imagem como **mapa de posições, proporções, alinhamentos, estilo e hierarquia visual**; conteúdos ilustrativos são apenas pistas para identificar componentes.
4. Produz o mapeamento **região da imagem → componente real já existente**, sem inventar correspondência quando houver dúvida substancial.
5. Planeja **alterações mínimas de apresentação** nos arquivos React/HTML/CSS/SCSS ou tecnologia correspondente, preservando o restante.
6. Testa a alteração em **prévia isolada**, quando disponível e segura, sem modificar o código oficial antes de aprovação.
7. Renderiza a tela real na resolução de referência, obtém **screenshots reais** e compara **posições e geometria dos componentes**, considerando que os textos e imagens reais podem diferir dos ilustrativos.
8. Refina as diferenças importantes em um número limitado de tentativas, sem alterar dados ou lógica.
9. Apresenta resultado real, diferença de layout, arquivos modificados e mudanças propostas para **Aprovar / Recusar**.
10. Com aprovação explícita, verifica o estado atual do código, aplica **apenas o patch autorizado** e valida novamente. Com recusa, não modifica o projeto oficial.

**Não pedir ao usuário que descreva cada posição manualmente se a imagem já mostra isso.** Solicitar esclarecimento somente quando for realmente impossível associar um elemento da referência a um componente existente.

---

## 4. Fidelidade Visual Máxima: como medir corretamente

A fidelidade é avaliada principalmente pela **organização dos componentes existentes**, não pela identidade literal de pixels ou textos da imagem.

**Prioridade P0 — estrutura funcional e preservação**

- O elemento correto do projeto foi associado à região correta da referência.
- Nenhum dado, texto, asset ou comportamento real foi substituído ou congelado.
- Nenhum componente foi criado ou excluído sem autorização.
- Os eventos e estados dinâmicos funcionam depois da mudança.

**Prioridade P1 — geometria fiel**

- Coordenadas e proporções relativas dos blocos, alinhamento entre elementos, tamanho dos containers, margens, padding e espaçamentos.
- Hierarquia e composição, posições de retratos, títulos, cards, bordas e botões.
- Ausência de overflow, cortes e colisões indevidas, preservando sobreposições intencionais.

**Prioridade P2 — acabamento visual**

- Tipografia, cores, molduras, bordas, efeitos e `object-fit`, quando o usuário desejar aproximar também esses aspectos da referência.
- Responsividade e diferentes comprimentos de texto **sem perder o posicionamento principal**.

### Comparação objetiva

- Priorizar **bounding boxes/âncoras, dimensões relativas, alinhamentos e relações espaciais** dos componentes correspondentes.
- Comparar screenshots verdadeiros com viewport, zoom e estado visual documentados.
- Evitar usar diferença pixel a pixel como métrica exclusiva quando a referência contém textos/imagens ilustrativos distintos dos reais.
- Ao comparar regiões dinâmicas, avaliar posição e caixa do componente, **não exigir que o texto real tenha o mesmo conteúdo ou tamanho do texto fictício**.
- Não mascarar defeitos de clipping, alinhamento, recorte ou regressões.
- Não declarar “100% fiel” sem comprovação; indicar divergências residuais e limitações.

---

## 5. Arquitetura funcional proposta

**Diretriz:** investigar e reutilizar o código efetivamente existente da Normandy Desktop. Nomes de serviços abaixo representam responsabilidades, não uma exigência para criar módulos duplicados.

### A. Entrada pelo modo existente

- Reutilizar os componentes e anexos do recurso **Mudar visual → Referência visual**.
- Tratar a imagem como `layout_guideline`, não como `asset_to_insert`.
- Preservar separação e testes do modo **Usar no projeto**.
- Associar projeto, worktree, sessão, tela/rota, resolução e hash da imagem à tarefa.
- Manter a operação genérica entre projetos compatíveis; a seleção de contexto serve para isolamento e escopo, não para ativar lógica de domínio específica.

### B. Inventário obrigatório da tela atual

- Identificar componentes React/DOM reais, estrutura de layout, estilos, assets referenciados, dados e interações existentes.
- Distinguir componentes locais e componentes/estilos compartilhados.
- Registrar quais componentes devem ser movimentados ou reestilizados; os demais são protegidos.
- Quando houver Canvas/WebGL ou UI sem estrutura DOM, usar método compatível e declarar limites.

### C. Interpretador do gabarito visual

- Extrair regiões, caixas, âncoras, tamanhos, espaçamentos, estilos e relações espaciais.
- Entender textos, números e imagens fictícios **somente como indícios de função e local esperado**.
- Armazenar especificação verificável do layout (por exemplo, `reference_layout_map`) sem copiar conteúdos da imagem para os bindings do projeto.
- Registrar incertezas e confiança de associação.

### D. Associador referência → componente existente

- Construir um mapa `região da referência → elemento EXISTENTE na tela → ajustes visuais necessários`.
- **Não construir novos bindings** apenas por existir um placeholder na imagem.
- Verificar bindings reais para assegurar que permaneçam **inalterados**, não para substituir dados.
- Se a imagem contiver elementos sem componente correspondente, registrar `sem correspondência` e **não criar automaticamente**.
- Se existir componente atual sem equivalente na imagem, preservar esse componente e indicar eventual conflito de espaço.
- Descrever e associar elementos conforme evidência local; não exigir nem inserir identificadores de domínio como piloto, personagem ou produto.

### E. Planejador e executor de patch mínimo

- Alterar primeiramente posicionamento, grid/flex, dimensões e estilos locais necessários.
- Preservar JSX estrutural, eventos, componentes existentes, acessibilidade, estados e fluxo de dados, salvo necessidade técnica comprovada e expressamente autorizada.
- Evitar estilos globais que afetem outras telas sem análise de impacto.
- Trabalhar de preferência em prévia isolada e versionar a proposta com hash/revisão.

### F. Captura, comparação e refinamento

- Aproveitar Playwright, capturas reais, prévias e análise visual existentes **somente após confirmar que funcionam no projeto e ambiente atuais**.
- Comparar componentes existentes com posições-alvo do gabarito; respeitar conteúdo real diferente.
- Refinar em ciclos limitados, evitando loops caros e mudanças cosméticas sem benefício claro.
- Exibir screenshots reais e divergências mensuráveis; não usar mockups gerados como evidência de implementação.

### G. Revisão e QA sob demanda

- Oferecer **Aprovar/Recusar** para alterações no projeto oficial, com diff e proteção contra conflitos.
- Oferecer futuramente **Scan Manual / Verificar layout** por solicitação do usuário, sem observação automática permanente.
- Histórico de tentativas, screenshots, alterações, falhas e decisões por projeto.

---

## 6. Roadmap de implementação — 8 etapas

### ETAPA 1 — Auditoria e consolidação da base (CONCLUÍDA no trabalho relatado)

**Objetivo:** examinar o fluxo atual de Mudar visual, reunir arquitetura e consolidar a `main` mais recente na worktree de desenvolvimento.

**Estado relatado:** integração de `main` em `feature/visual-qa` concluída com o commit `533dfab`; compilação e abertura da interface atualizada confirmadas pelo usuário; validações anteriores comunicadas pela Normandy Criadora.

**Atenção:** não repetir merges, copiar a `main` ou reverter o estado atual sem motivo e autorização. A implementação antiga de captura Windows permanece preservada, mas deixa de ser prioridade.

**Aceite:** base de desenvolvimento atualizada e íntegra para iniciar a interpretação de referências.

### ETAPA 2 — Interpretar gabarito e inventariar componentes visuais (CONCLUÍDA)

**Objetivo:** identificar visualmente **onde a referência posiciona cada elemento que aparece na imagem ATUAL**, sem determinar ainda o arquivo, JSX, seletor ou binding que o implementa.

**Implementar:**
- Interpretar região, posição, proporção, hierarquia e estilo da imagem.
- Inventariar elementos e contêineres distinguíveis na imagem ATUAL, com localização, estrutura visual, confiança e evidência de pixels.
- Criar mapa estruturado `região visual Objetivo → elemento visual correspondente na Atual`; manter a identidade do elemento como descrição visual, sem alegar identidade de código.
- Separar conteúdo ilustrativo de alterações de layout.
- Registrar elementos sem correspondência sem criá-los.
- Validar bounds, correspondências e hierarquia nas duas imagens com coordenadas normalizadas independentes; derivar a apresentação espacial dos bounds validados e preservar a resposta original.
- Garantir que **Usar no projeto** não mude.

**Aceite:** os elementos visuais da referência são associados a elementos correspondentes observáveis na imagem ATUAL, com bounds/hierarquia válidos, evidências coerentes e conteúdo ilustrativo separado; nenhum arquivo, placeholder, componente, dado ou binding do projeto é alterado. O mecanismo e o contrato passam fixtures de topologias distintas e não dependem de nomes ou componentes exclusivos do RIFFSHOT. `projectIdentityStatus=pending_project_inspection` não bloqueia esta etapa: identidade de código não é um resultado de pixels.

### ETAPA 3 — Associar regiões visuais ao código-fonte e preparar diagnóstico (EM IMPLEMENTAÇÃO PARCIAL — 22/11/2026)

**Objetivo:** associar as regiões visuais já mapeadas aos componentes, arquivos, seletores, estilos e bindings do projeto/worktree explicitamente selecionados, e preparar um diagnóstico de layout sem alterar código ou dados.

**Implementar:**
- Vincular a inspeção ao `projectId`, `worktreeId`, sessão, `analysisId` e tela/rota selecionados; suportar raiz Git e diretório Gitless sem depender de comandos Git.
- Reutilizar `project_file_entries` e o indexador `project_source_index` para inventário limitado read-only de fontes. A leitura é restrita a extensões conhecidas, diretório canônico selecionado, tamanhos/contagens limitados e hash revalidado; rejeita symlinks/escapes e não executa fontes. Permanecem critérios de teste adicionais para traversal, symlinks e limites no comando DOM.
- Classificar tecnologias por manifestos/arquivos sem executar scripts do projeto. Criar adapters independentes por sintaxe para componentes/seletores/estilos/bindings; iniciar com fixtures TSX/JSX + CSS/SCSS e HTML/CSS. Tecnologias não suportadas ou sem evidência suficiente devem retornar `unsupported`, `ambiguous` ou `unmapped`, sem inventar associação. Não depender de parser transitivo de `package-lock.json` nem assumir que uma devDependency de Normandy esteja disponível no runtime empacotado; decisão de parser/licença/bundle antecede sua adoção.
- Produzir um registro versionado separado do `ReferenceLayoutMap` v2, referenciando cada `regionId` e guardando candidatos, arquivo relativo, símbolo/componente, selector quando observável, regra/declarações de estilo, binding quando comprovado, ranges/linhas, hash do arquivo, evidência e confiança. Manter o mapa e a resposta originais imutáveis.
- Se houver preview localhost, só associar DOM/selector após confirmação de que o servidor pertence à worktree selecionada. O comando `project_visual_code_associations_rendered` verifica servidor/contexto antes e depois da captura, inspeciona apenas a rota da mesma origem local e não inicia servidor.
- Derivar uma proposta de alterações de grid, posição, tamanho, alinhamento e espaçamento do mapa+associações; proteger explicitamente dados, assets, bindings, eventos e lógica. Não aplicar alterações nesta etapa (aplicação é Etapa 4).
- Tratar código, comentários, manifestos e conteúdo do projeto como dados não confiáveis. Qualquer uso do OpenCode para resolver ambiguidades deve reutilizar o engine e modelo/variante explicitamente selecionados, com ação/aprovação explícita; não criar um motor de IA ou executar novas inferências automaticamente.

**Progresso implementado em 22/11/2026:**
- `project_source_index` exige `projectId`, `worktreeId`, `sessionId` e diretório; o catálogo confirma projeto aberto/selecionado, worktree selecionada e sessão selecionada antes de enumerar. A associação recebe `analysisId` e carrega o mapa v2 pelo projeto de armazenamento derivado da worktree e pela sessão exata.
- O indexador limitado cobre `.ts/.tsx/.js/.jsx/.mjs/.cjs/.html/.css/.scss/.sass`, rejeita symlinks/escapes, não executa código e revalida tamanho/SHA-256 antes da análise. Registros de associação v1 são sidecars em AppData, isolados por hashes de projeto/worktree/sessão e mantêm revisões distintas quando os arquivos mudam.
- Adapters lexicais extraem declarações/componentes React, tags HTML/JSX inclusive multilineares e atributos/bindings simples, além de seletores CSS/SCSS com declarações. Estilos são vinculados a nós apenas quando classes/IDs explícitos coincidem. Saídas guardam `regionId`, status, candidatos, caminhos relativos, linhas, hashes, seletor/estilos/bindings, evidência e confiança heurística.
- Ambiguidades do mapa visual permanecem ambíguas; elementos sem correspondência permanecem `unmapped`; tecnologias/estruturas sem candidatos extraíveis podem ser `unsupported`. Nenhuma alteração foi feita em layouts de projetos, nem houve inferência.
- A interface Analisar visual apresenta **Investigar componentes do projeto** para um mapa v2 válido, inclusive em análises salvas. O resultado mostra região/status, candidatos, componente/tag, arquivo/linhas/hash, seletor, estilos, bindings, evidência e confiança heurística; **Consultar registros anteriores** lista revisões anteriores do projeto/worktree/sessão selecionados. O estado local é limpo ao trocar contexto.
- A ação **Confirmar no DOM renderizado** exige localhost já ativo e verificado para a mesma worktree e uma rota local. O snapshot é temporário, limitado a 1.000 elementos/1 MiB, sem texto/valores de formulário, com requisições externas bloqueadas; a origem/worktree/contexto são revalidados antes de persistir. O histórico mantém registros DOM em revisão separada e aceita o formato anterior.
- Estados DOM: `confirmed` requer seletor único estável (`id`/`data-testid`), visível, sobreposição geométrica IoU ≥ 0,5, snapshot não truncado e zero bloqueios externos; `probable`, `ambiguous`, `unmapped` e `unsupported` preservam incerteza. Candidatos fora dos bounds não tornam ambíguo um elemento único que coincide espacialmente.
- E2E Tauri com IPC real passou em perfil/AppData efêmero e projeto Gitless sintético: replay local do mapa fixture, associação TSX+SCSS, inspeção DOM confirmada em `/`, ambiguidade por seletor duplicado em `/nested`, histórico de rotas, rejeição de consulta cruzada de projeto e sessão e hashes de fonte inalterados. Nenhuma inferência foi acionada. Capturas finais desktop/mobile: `screenshots/visual-code-associations/desktop-final-6.png` e `screenshots/visual-code-associations/mobile-final-6.png`.
- Limite explícito: adapters continuam heurísticos e não são parsers completos; JSX/HTML complexo, frameworks não cobertos, resolução de imports/bindings entre módulos e validade semântica geral não estão comprovados. A validação ponta a ponta usa fixtures temporárias, não projeto real do usuário. A Etapa 4 permanece fora de escopo.
- **Pendente para validação real:** ainda não há projeto real autorizado com preview dessa worktree já ativo. Não foi inventado caminho, ampliada permissão ou iniciado servidor externo; a confirmação em projeto real permanece pendente e não invalida os resultados de fixture.
- Os dois PNG locais em `references/visual-layout/` permanecem fora do commit; o teste automatizado não depende deles, e sua distribuição/licença não foi estabelecida.

**Critérios de aceite propostos:**
- Cada associação comprovada aponta a um caminho relativo e a evidência revalidável no projeto correto; selector/estilo/binding só são afirmados quando existe referência concreta no código/DOM. Evidência insuficiente permanece ambígua ou sem correspondência.
- Fixtures isoladas cobrem React/TSX+CSS/SCSS e HTML/CSS em projetos Git e Gitless, seletores duplicados, elementos sem match, bounds com ambiguidades e mudança/hash de arquivo entre inventário e leitura.
- Testes provam contenção por project/worktree/session, rejeição de traversal/symlink/outside-root/arquivo excessivo e ausência de qualquer gravação/execução de script; os resultados mantêm isolamento por projeto e sessão.
- Nenhuma modificação de código do projeto alvo, nenhuma aplicação de layout (Etapa 4) e nenhuma inferência sem autorização explícita.

**Aceite:** mapa visual e associação de fonte ficam ligados por evidências verificáveis a componentes existentes do projeto selecionado, com confiança/ambiguidades explícitas; o diagnóstico mostra onde as caixas atuais/objetivo diferem sem substituir ou reinventar componentes. O plano de patch não aplica mudanças.

### ETAPA 4 — Ajuste real dos componentes em prévia isolada

**Objetivo:** aproximar a interface renderizada do gabarito, modificando exclusivamente a apresentação necessária.

**Implementar:**
- Criar patch mínimo para componentes/estilos existentes.
- Executar alterações em prévia isolada quando tecnicamente viável.
- Manter dados e assets originais, handlers, navegação e demais comportamentos.
- Verificar que os elementos continuam sendo os mesmos componentes funcionais.
- Não aplicar ao projeto oficial antes da autorização vinculada ao patch.

**Aceite:** página em prévia exibe os **mesmos elementos reais em novas posições**, com comportamento preservado.

### ETAPA 5 — Captura real e comparação geométrica

**Objetivo:** medir o grau de correspondência com o gabarito.

**Implementar:**
- Produzir screenshot real com Playwright/mecanismo adequado no viewport-alvo.
- Comparar posições, dimensões, alinhamentos, hierarquia e estilo dos componentes existentes.
- Detectar cortes, sobreposições indevidas e problemas com textos reais.
- Registrar diferenças relevantes e limites de avaliação.

**Aceite:** screenshot verdadeiro e relatório claro mostram onde componentes reais estão corretamente posicionados e onde ainda divergem.

### ETAPA 6 — Refinamento limitado, aprovação e aplicação segura

**Objetivo:** atingir a maior fidelidade visual viável, sem alterações não autorizadas.

**Implementar:**
- Refinar posições e apresentação em poucas iterações verificadas.
- Não mudar textos, números, assets, fontes de dados ou lógica para melhorar uma pontuação visual.
- Mostrar referência, resultado renderizado, diferença e patch para Aprovar/Recusar.
- Bloquear aplicação quando o código-base tiver mudado; revalidar após aprovação.
- Oferecer reversão sem prejudicar outras alterações do usuário.

**Aceite:** melhoria visual comprovada e funcionamento preservado, com recusa sem aplicação e aprovação restrita ao patch exibido.

### ETAPA 7 — QA Visual por Scan Manual

**Objetivo:** permitir solicitar inspeção pontual de problemas de interface, sem monitorar janelas continuamente.

**Implementar:**
- Botão **Verificar layout / Scan Manual** usando rota ou prévia acessível.
- Detectar problemas comprováveis de overflow, clipping, alinhamento e legibilidade.
- Considerar molduras e efeitos intencionais de UI de jogos.
- Relatar problemas e propostas sem alterar código silenciosamente.

**Aceite:** um scan solicitado relata ocorrências verificáveis com evidências e não executa monitoramento em segundo plano.

### ETAPA 8 — Robustez, múltiplos projetos e validação final

**Objetivo:** consolidar o fluxo de Referência visual 2.1 como recurso seguro e confiável.

**Implementar:**
- Isolar tarefas por projeto, worktree, sessão, tela e referência.
- Testar diferentes viewports, textos curtos/longos e entidades/estados dinâmicos que existam em cada projeto validado (personagens são somente um exemplo da fixture RIFFSHOT).
- Validar o mesmo fluxo em projetos compatíveis distintos, confirmando que seleção de projeto muda apenas o contexto/evidências e não aciona regras específicas de RIFFSHOT ou de outra fixture.
- Validar cancelamento, histórico, custo de IA, limites e erros claros.
- Garantir ausência de regressões em **Usar no projeto** e outros recursos.
- Documentar limitações de tecnologia e precisão.

**Aceite:** em uma tela real, uma imagem fictícia de gabarito consegue orientar o reposicionamento de componentes existentes com fidelidade demonstrável e sem comprometer dados ou funcionalidades.

---

## 7. Casos de teste obrigatórios

| Caso | Evidência exigida |
|---|---|
| **A — Gabarito com nomes e números falsos** | Os mesmos componentes reais são movimentados; textos e valores verdadeiros permanecem intactos e dinâmicos |
| **B — Troca de personagem/estado** | Nome, retrato e estatísticas continuam mudando normalmente depois do ajuste de layout |
| **C — Componente que não aparece na imagem** | Continua existente e funcional; não é apagado automaticamente |
| **D — Elemento na referência que não existe no projeto** | Registrado como não mapeado, sem criação automática |
| **E — Asset ilustrativo diferente** | O asset real permanece o mesmo; somente enquadramento/posição de exibição pode mudar |
| **F — Diferentes resoluções e textos longos** | Layout mantém hierarquia pretendida sem clipping ou regressões graves |
| **G — Usar no projeto** | Fluxo independente e comportamento atual preservados |
| **H — Aprovar/Recusar e alterações concorrentes** | Recusa não altera o projeto; aprovação não sobrescreve alterações recentes |
| **I — Fidelidade real** | Comparação usa screenshots reais e geometria; não afirma identidade de pixels só porque o mockup tem dados falsos |
| **J — Neutralidade entre projetos** | Projetos compatíveis usam o mesmo fluxo sem ramificações por nome/domínio de fixture; dados, assets e comportamentos de cada projeto permanecem isolados e preservados |

---

## 8. Restrições permanentes de segurança e execução

1. **Trabalhar apenas na worktree autorizada** `feature/visual-qa`; não editar a `main` nem `dev/3d` sem autorização.
2. Não executar `merge`, `rebase`, `reset`, `clean`, `stash`, commit, push ou release sem autorização específica.
3. Não desfazer o merge `533dfab` nem repetir a consolidação já realizada sem evidência de necessidade.
4. Preservar o módulo de captura Windows experimental e os arquivos existentes da Visual QA, sem ativá-los no novo fluxo por padrão.
5. Não duplicar pipelines de anexos, preview, inferência ou relatórios existentes sem justificativa.
6. Não enviar imagens ou código a provedores remotos sem transparência e consentimento compatíveis com o fluxo existente.
7. Usar verificações determinísticas quando possíveis e IA visual apenas quando necessária; limitar tentativas, consumo e concorrência.
8. Não fazer alterações silenciosas no código oficial sem aprovação de patch concreto, mantendo mecanismo de prévia isolada quando suportado.
9. Em caso de dúvida substancial sobre correspondência de elementos, **não inventar**; sinalizar a ambiguidade.
10. Informar separadamente o que foi implementado, testado, demonstrado e o que continua planejado.

---

## 9. Critério final de sucesso

O recurso será considerado pronto quando, para uma interface web suportada:

- [ ] O usuário envia uma imagem pela opção **Referência visual**.
- [ ] A Normandy reconhece componentes **já existentes** na tela atual.
- [ ] O sistema associa regiões do gabarito aos componentes reais, com evidência.
- [ ] Ajusta esses componentes para corresponder à posição e composição da referência.
- [ ] Mantém **todos os dados, textos, números, imagens, assets, eventos e bindings reais**.
- [ ] Não cria ou exclui elementos sem autorização.
- [ ] Renderiza a tela real, compara geometria e refina diferenças relevantes.
- [ ] Comprova que dados dinâmicos e interações continuam funcionando.
- [ ] Apresenta patch e comparação antes de solicitar aprovação.
- [ ] Preserva **Usar no projeto**, múltiplos projetos e o isolamento de contexto.
- [ ] Disponibiliza QA pontual via **Scan Manual**, sem captura permanente.

**Princípio final:** **não reconstruir nem preencher a imagem; usar a imagem como GABARITO para reorganizar o que já existe na tela, preservando integralmente seu conteúdo e funcionamento.**

---

## 10. Próxima instrução sugerida à Normandy Criadora

**Modelo recomendado:** Kimi — **High** (se disponível)
**Etapa atual:** **3 de 8 — Associar regiões visuais ao código-fonte e preparar diagnóstico (parcial)**
**Worktree:** `feature/visual-qa`
**Pendência de validação:** projeto real autorizado com preview já ativo; não iniciar servidor externo nem avançar à Etapa 4.

> Leia `docs/Normandy_Referencia_Visual_2_1_Roadmap_Corrigido.md`. Ele substitui o plano v2.0 como especificação ativa. A imagem anexada ao modo **Mudar visual → Referência visual** é **somente um gabarito de posicionamento dos componentes que já existem na tela**, NÃO uma interface nova a construir nem conteúdo a copiar. Implemente **somente a Etapa 2**: interpretação de regiões da referência, inventário dos componentes atuais e mapa `região → componente existente`, com testes. Preserve dados, assets, lógica, o fluxo **Usar no projeto** e o trabalho das outras worktrees. Não implemente reposicionamento ou aplicação de patches ainda; sem commit, push ou merge. Entregue evidências e testes, depois aguarde aprovação.
