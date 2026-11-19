# NORMANDY DESKTOP — REFERÊNCIA VISUAL 2.0 + QA SOB DEMANDA

**Projeto:** Normandy Desktop  
**Versão:** 2.0 — mudança de direção aprovada pelo usuário em 19/11/2026  
**Estratégia escolhida:** **B — Fidelidade visual máxima à referência**, preservando dados e comportamentos reais do projeto  
**Prioridade:** aprimorar o recurso existente **Mudar visual → Referência visual**; conservar **Usar no projeto**  
**Situação:** especificação revisada; nova implementação **não iniciada nem validada** por este documento  
**Substitui como plano de trabalho ativo:** `Normandy_Visual_QA_Roadmap_Completo.md` (v1.0, QA com observação contínua). Preservar a versão anterior para histórico.  
**Escopo de implantação inicial:** páginas e interfaces web de projetos acessíveis pelo Normandy Desktop; outras tecnologias somente após avaliação de capacidade real.

---

## 1. Decisão de produto e mudança de prioridade

A versão 1.0 tinha como centro uma **QA que observa uma janela do usuário continuamente**, detecta problemas espontaneamente e propõe correções. O objetivo principal agora é diferente e mais específico:

> **O usuário envia uma imagem que representa a interface desejada. A Normandy usa essa imagem como especificação geométrica e visual, encontra os componentes e dados REAIS do projeto, altera o frontend preservando a funcionalidade, renderiza a tela de verdade, compara com a referência e refina o resultado até atingir a maior fidelidade viável, mediante limites de custo e validação.**

### Decisões explícitas

1. **Referência Visual 2.0** é o fluxo prioritário; deve aproveitar a aba existente **Mudar visual**.
2. O usuário escolheu **Modo B: fidelidade visual máxima**, não apenas uma interpretação aproximada ou reprodução da estrutura em linhas gerais.
3. A referência pode conter **nomes, números, rótulos, imagens e descrições de exemplo**. Em regra, esses elementos definem função, posição e estilo; o sistema deve preencher os equivalentes **com dados e assets reais existentes**, nunca inventar ou congelar o exemplo no código.
4. **Usar no projeto** já atende bem a um objetivo diferente (usar a imagem enviada como asset literal) e deve **continuar funcionando sem regressões**. Não confundir os dois fluxos.
5. **Não é necessário observar a tela continuamente**, enumerar janelas Windows nem manter captura nativa de janela ativa para cumprir a nova prioridade.
6. A **QA continua existindo**, mas como validação visual **sob demanda** e como verificação automática ao final de uma tarefa de mudança visual, usando prévias/screenshot reais quando disponível.
7. **Nenhuma mudança no projeto oficial sem consentimento apropriado**: preparar e validar em ambiente isolado quando possível; mostrar alterações e aplicar somente o patch autorizado, verificando conflitos.
8. Preservar histórico e trabalho da antiga Visual QA; **não deletar ou sobrescrever** módulos, branches ou worktrees da implementação anterior por causa desta decisão.

### Distinção entre os dois botões existentes

| Ação escolhida na interface | Significado vinculante | Comportamento esperado |
|---|---|---|
| **Referência visual** | A imagem é um **modelo de layout e composição** | Reproduzir estrutura, estilo e posições com os **dados reais**; usar o arquivo como referência de comparação, não como substituto estático de toda a interface |
| **Usar no projeto** | A imagem é um **asset para incorporar literalmente** | Manter a incorporação do arquivo real, sem redesenhá-lo nem trocar seu conteúdo por dados dinâmicos |

Não inferir que todo texto na imagem é uma instrução de copiar o texto literalmente. Também não inferir que todo elemento ilustrativo deve ser substituído: a classificação deve considerar a função do elemento, o projeto e as instruções explícitas do usuário. Quando o mapeamento for realmente indeterminado, apresentar a lacuna em vez de alucinar dados.

---

## 2. Experiência desejada, do início ao fim

1. O usuário abre **Mudar visual → Referência visual** e envia uma imagem de exemplo.
2. Informa a tela/rota de destino se já não estiver inequívoca no contexto da sessão. A Normandy determina o viewport de referência (largura, altura, escala) e conserva as preferências/instruções do usuário.
3. A Normandy **interpreta a imagem**: blocos, posições, dimensões relativas, hierarquia visual, tipografia, espaçamentos, cores, bordas, camadas, imagens e áreas reservadas a conteúdo.
4. A Normandy **inspeciona o projeto real**: componente de tela, estilos, componentes compartilhados, fontes de dados, bindings, estados, assets e interações. Não basta reconhecer o nome de um arquivo CSS.
5. A Normandy constrói um **mapa semântico referência → dado/componente real**: por exemplo, “NOME DO PILOTO” → `driver.name`, “DESCRIÇÃO EXEMPLO” → descrição real do piloto selecionado, “VELOCIDADE 00” → atributo calculado ou armazenado no projeto.
6. A Normandy prepara **uma alteração mínima de frontend**, evitando substituir a interface por screenshot, canvas estático ou valores fictícios. Mantém estados, eventos, navegação, loading, dados dinâmicos e responsividade.
7. Em prévia isolada sempre que tecnicamente viável, **renderiza a interface de verdade**, com viewport e estado comparáveis aos da referência, captura um screenshot real e mede as divergências.
8. Corrige erros de geometria, escala, alinhamento, tipografia e composição dentro de **limites de tentativas, tempo e custo**. Não executa loops ilimitados de IA.
9. Mostra **referência, resultado real e diferenças**, informa o que mudou, se os dados estão vinculados de verdade e quais divergências restam; disponibiliza **Aprovar / Recusar** quando houver patch a aplicar ao projeto oficial.
10. Ao aprovar, verifica se o código mudou desde a prévia, aplica apenas o patch aprovado e valida o resultado real. Se ocorrer conflito, **não sobrescreve**; recalcula ou pede nova aprovação.
11. O usuário pode solicitar **Verificar layout / Scan manual** para localizar defeitos objetivos na página atual, sem habilitar observação de tela permanente.

### Exemplo concreto (RIFFSHOT RACING)

**Imagem enviada:** mockup de tela de seleção de personagem mostrando nome genérico, avatar ilustrativo, descrição fictícia, informações fictícias e molduras em posições exatas.  
**Resultado esperado:** a tela real mantém a composição espacial indicada pela referência, mas usa **personagem selecionado, retrato correspondente, descrição real e atributos reais** já presentes no projeto; a troca de personagem continua funcionando. Molduras, camadas, brilhos e sobreposições intencionais são preservados.  
**Falha proibida:** copiar o texto e os números da imagem como constantes, inventar dados, colocar uma imagem plana sobre a interface ou reorganizar tudo “mais ou menos parecido” sem verificar o resultado renderizado.

---

## 3. O que significa “fidelidade visual máxima”

É um **objetivo de engenharia**, não uma promessa impossível de igualdade perfeita de pixels. A comparação deve ser feita em **condições equivalentes**, com relatório transparente sobre as diferenças entre uma imagem de exemplo e uma tela dinâmica.

### Prioridades de fidelidade

**P0 — Obrigatórias**
- Mesmas regiões funcionais, mesma hierarquia e mesma posição relativa dos blocos principais.
- Dados reais associados aos locais corretos, sem placeholders persistentes.
- Interações, lógica, estados e dados existentes preservados.
- Sem cortes, colisões, overflow indevido ou elementos inacessíveis.

**P1 — Precisão visual**
- Tamanho e alinhamento de caixas, margens, padding, gaps, bordas e arredondamentos.
- Tipografia, peso, line-height, wrapping e espaço disponível para texto real.
- Escala, recorte, `object-fit`, proporção e posição de imagens reais.
- Cores, gradientes, sombras, brilho e ordenação de camadas relevantes.

**P2 — Polimento**
- Diferenças menores de antialiasing, fontes disponíveis, rendering de navegador e detalhes cosméticos.
- Ajustes responsivos além do viewport-alvo, sem distorcer a composição pretendida.

### Regras de correspondência

- Primeiro comparar **geometria e semântica** de regiões correspondentes; depois diferenças de aparência. Um pixel diff bruto **não deve ser a métrica única**, porque textos/dados reais variam da referência.
- Para comparar regiões com dados fictícios vs reais, usar retângulos, alinhamentos, estilos e espaços ocupados; opcionalmente mascarar o conteúdo textual dinâmico durante comparação fotométrica, **sem esconder clipping ou problemas de alinhamento**.
- Reportar **não conformidades verificáveis**, sem inventar números de precisão.
- A referência é **prioritária para estilo e composição**, salvo instruções explícitas para preservar uma parte específica do design atual.
- Se a referência for de uma resolução fixa, preservar a **fidelidade máxima nessa resolução**, ao mesmo tempo oferecendo comportamento razoável em outros viewports. Não impor coordenadas fixas que destruam responsividade.
- Se for impossível alcançar uma igualdade visual por diferença de conteúdo real, disponibilidade de fontes/assets, viewport ou limitações da tecnologia, comunicar a limitação com evidências.

---

## 4. Arquitetura funcional proposta

**Nota:** responsabilidades propostas; reaproveitar e **verificar no código atual** antes de criar novos módulos.

### A. Entrada e classificação de imagem

- Reutilizar os anexos e o fluxo **Mudar visual → Referência visual** do Normandy Desktop.
- Preservar o fluxo e os testes de **Usar no projeto**.
- Validar formato, dimensões, tamanho e origem da imagem.
- Guardar hash da referência e contexto imutável da tarefa: projeto, worktree, sessão, tela/rota, viewport, instruções do usuário.
- Separar referência de layout, asset literal e outras imagens de contexto; impedir mistura acidental.

### B. Interpretador visual

- Usar capacidade de visão disponível e efetivamente testada; não presumir que todo modelo no OpenCode aceite imagens.
- Extrair regiões, coordenadas relativas e absolutas estimadas, camadas, estilos e relacionamentos.
- Produzir uma especificação intermediária estruturada e inspecionável (por exemplo, `visual_layout_spec`) com **níveis de confiança**, indicando o que é observação e o que é hipótese.
- Identificar placeholders e exemplos de conteúdo; **não tratá-los como verdade do projeto**.

### C. Inventário do projeto e mapeamento semântico

- Examinar DOM/React, CSS/SCSS, estados, dados, bindings, rotas, assets, componentes e dependências compartilhadas quando aplicável.
- Identificar onde estão os dados reais e como são atualizados.
- Manter o vínculo entre **região da referência → papel do elemento → componente real → fonte de dados real**.
- Classificar cada região como `real_data`, `asset_existing`, `decorative`, `static_literal_approved`, `unknown`.
- Quando a fonte de dados não existir, **não inventar**; registrar pendência ou pedir autorização para criar algo novo.
- Não quebrar comportamento de seleção, filtros, navegação, responsividade, acessibilidade nem estados vazios/loading.

### D. Planejador de mudanças frontend

- Propor mudanças mínimas nos componentes e estilos existentes.
- Preservar partes não relacionadas e regras por projeto.
- Cuidar de breakpoints, textos longos, variações de imagens e camadas decorativas.
- Identificar impacto sobre estilos compartilhados antes de alterar arquivos globais.
- Não usar um screenshot como substituto estático da interface.

### E. Prévia e renderização reais

- Reutilizar, quando comprovado, Playwright, scripts de captura, estágio de prévia e módulos de relatório já existentes.
- Tentar reproduzir rota, resolução, zoom, estado selecionado, dados e fontes comparáveis.
- Gerar screenshot **real da aplicação renderizada**, metadados (viewport, URL/rota, estado, revisão) e, quando útil, bounding boxes do DOM.
- Se a interface usar Canvas/WebGL, adaptar medições e ser explícito sobre as limitações do DOM.
- Não tratar imagens geradas artificialmente como prova de correção.

### F. Comparador e refinador limitado

- Comparar hierarquia, geometria, recorte, alinhamentos, legibilidade e estética.
- Gerar lista de diferenças ordenadas por prioridade; reduzir falsos positivos (animação, efeito visual intencional, texto dinâmico).
- Refinar apenas com evidência de melhoria; limitar tentativas e encerrar se estiver piorando, estagnado ou consumindo recursos excessivos.
- Registrar as iterações, capturas e mudanças reais para auditoria.

### G. QA manual e revisão supervisionada

- **Verificar layout / Scan manual**: avaliar a rota/página solicitada e gerar ocorrências objetivas sem captura contínua.
- Ao fim de mudança visual, executar QA direcionada automaticamente, sempre que a prévia estiver disponível.
- Mostrar comparação **Referência / Resultado real / Diferenças**, com indicação de regiões e arquivos alterados.
- Pedir **Aprovar / Recusar** para aplicar patch ao projeto oficial; recusa não altera projeto.
- Apresentar limites honestos se não houver captura ou IA funcional.

### H. Segurança, estado e histórico

- Patches inicialmente isolados quando possível, sem sobrescrever alterações locais de outras sessões.
- Validar hashes/baselines antes de aplicar; abortar em conflito.
- Preservar isolamento por projeto, worktree e sessão; limpar artefatos temporários com segurança.
- Manter histórico de referências, decisões, diffs, capturas, testes e reversões.
- Sem commit, push, merge, deploy, publicação ou alteração global do OpenCode sem autorização separada.
- Exigir ciência do usuário antes de enviar imagens, dados ou código a serviços externos quando aplicável.

---

## 5. Roadmap revisado — oito etapas, com critérios objetivos de aceite

### ETAPA 1 — Rebase de contexto e auditoria do fluxo atual (primeiro trabalho)

**Objetivo:** descobrir a implementação **mais atual** de `Mudar visual`, `Referência visual`, `Usar no projeto`, anexo de imagens, análise, agentes e prévia; definir baseline seguro antes de qualquer edição.

**Tarefas:**
- Confirmar diretório, branch/worktree, revisão Git e alterações locais da **Normandy principal** e da worktree `feature/visual-qa`.
- Identificar divergência: a worktree Visual QA foi criada de um commit anterior enquanto a `main` possuía mudanças não commitadas. **Não presumir que a worktree atual contenha o fluxo mais recente.**
- Preservar explicitamente o código experimental já criado para captura Windows (`visual_qa_capture.rs`, `VisualQaPanel.tsx` etc.). Não deletar nem integrar às cegas.
- Investigar a implementação atual das duas opções e os sistemas de captura, Qwen3-VL, OpenCode e prévia.
- Propor estratégia **não destrutiva** para atualizar a base da nova função, conforme estado confirmado do Git; usar cópias/branches/worktrees ou patches revisados somente quando autorizados, sem sobrescrever mudanças não commitadas.
- Selecionar um caso de teste reproduzível com referência contendo **dados fictícios** e interface alimentada por **dados reais**.

**Aceite:** relatório de arquivos reais, capacidades confirmadas, lacunas e plano específico; nenhuma alteração de código nem sincronização de branches nesta subfase. O usuário aprova o plano antes de começar a editar.

### ETAPA 2 — Contrato semântico da Referência Visual

**Objetivo:** fazer a imagem virar uma especificação de layout, **não** uma lista de textos a copiar.

**Tarefas:**
- Receber imagem e contexto de alvo/viewport.
- Extrair regiões, geometria, estilo, camadas e papel funcional.
- Classificar textos/números ilustrativos como placeholders quando apropriado.
- Criar estrutura intermediária com confiança, identificadores e regras de preservação.
- Diferenciar explicitamente **Referência visual** de **Usar no projeto** e adicionar testes que garantam que o segundo continue intacto.

**Aceite:** em referência de teste, a Normandy identifica onde ficam título, retrato, descrição, atributos e botões, sem afirmar que os exemplos são os dados verdadeiros.

### ETAPA 3 — Associação com componentes e dados reais

**Objetivo:** mapear cada área da referência ao elemento e fonte real do projeto.

**Tarefas:**
- Localizar rota, componentes, styles e stores/API/JSON/estado usados pela tela real.
- Construir mapa `região → componente → campo real` e estimar impacto sobre componentes compartilhados.
- Validar variações de dados (textos curtos/longos, personagens diferentes, valores dinâmicos).
- Registrar ausência de fontes verdadeiras; não criar valores falsos nem quebrar bindings.

**Aceite:** testes demonstram, para dois estados reais diferentes, que as regiões propostas recebem os valores certos sem conteúdo fictício fixado no código.

### ETAPA 4 — Implementação frontend de alta fidelidade, com isolamento

**Objetivo:** realizar o layout no código reutilizando componentes reais.

**Tarefas:**
- Gerar plano pequeno de alteração com arquivos, estilos e bindings atingidos.
- Executar mudanças em prévia/ambiente isolado quando viável.
- Priorizar posição, tamanho e hierarquia de regiões, depois detalhes de estilo.
- Preservar lógica, estados, eventos, assets originais e responsividade.
- Proteger código não relacionado; checar regressão de **Usar no projeto**.

**Aceite:** a página executa com dados reais, componentes funcionais e sem edição do projeto oficial antes de aprovação (quando a prévia isolada estiver disponível).

### ETAPA 5 — Captura real e comparação mensurável

**Objetivo:** provar o que realmente foi reproduzido.

**Tarefas:**
- Capturar a tela renderizada em viewport-alvo com Playwright/mecanismo existente, se suportado.
- Exibir referência e resultado real em condições comparáveis.
- Medir diferenças de contorno, localização, proporção, tipografia, overflow e imagem, considerando conteúdo dinâmico.
- Verificar uso de fontes, imagens, estados e resolução; registrar condições do teste.
- Exibir diferenças não resolvidas e limitações; não mascarar defeitos.

**Aceite:** comparação baseada em **screenshots reais**, com pelo menos uma divergência detectada e detalhamento verificável do que melhorou.

### ETAPA 6 — Refinamento iterativo e aprovação segura

**Objetivo:** perseguir fidelidade visual máxima com limites e controle humano.

**Tarefas:**
- Corrigir divergências prioritárias apontadas pela comparação.
- Limitar número de tentativas e chamadas de modelo; registrar custos aproximados quando disponíveis.
- Interromper ao atingir critérios, piorar, estagnar ou encontrar risco.
- Mostrar relatório final e **Aprovar / Recusar** para aplicar o patch ao projeto oficial.
- Conferir base/hash antes da aplicação, validar novamente após aplicar e permitir reversão segura.

**Aceite:** reprodução visual demonstravelmente melhor que a primeira prévia, dados dinâmicos preservados, recusa sem modificação, aprovação somente do patch visto e conflitos bloqueados com segurança.

### ETAPA 7 — QA Visual sob demanda (Scan Manual)

**Objetivo:** preservar uma função de QA útil sem observação de janela em tempo integral.

**Tarefas:**
- Comando **Verificar layout / Scan manual** sobre uma rota/página acessível e autorizada.
- Usar screenshots renderizados e medições DOM/CSS quando disponíveis; visão multimodal para casos contextualizados.
- Detectar overflow, clipping, texto em borda, desalinhamento, elementos encobertos, contraste e regressões.
- Evitar falsos positivos em UI de jogos (molduras, sprites, efeitos e sobreposições intencionais).
- Agrupar achados com evidências e severidade; preparar sugestões, sem editar silenciosamente.

**Aceite:** scan solicitado pelo usuário identifica um problema reproduzível, informa região/causa provável e não inicia monitoramento constante em segundo plano.

### ETAPA 8 — Consolidação, contextos múltiplos e robustez

**Objetivo:** transformar o fluxo validado em recurso estável do Normandy Desktop.

**Tarefas:**
- Tratar worktrees, múltiplos projetos e sessões paralelas com IDs e contexto imutáveis.
- Impedir referência, screenshot, patch ou decisão de atingir projeto errado.
- Validar diferentes viewports e conteúdos dinâmicos; estados vazios e carregamento.
- Refinar UX, comparações ampliáveis, histórico, cancelamento, erros, logs e limites de performance.
- Automatizar testes unitários/integrados/e2e direcionados quando ambiente viabilizar.
- Documentar escopo suportado e limites (Canvas/WebGL, renderização externa, fontes, conteúdo em movimento).

**Aceite:** fluxo completo demonstrado em projeto web real: referência → dados reais → patch isolado → renderização → comparação → refinamento → aprovação → aplicação → QA, sem regressão do botão **Usar no projeto** e sem monitoramento contínuo.

---

## 6. Critérios globais de qualidade e testes indispensáveis

### Caso A — Mockup com placeholders

**Dado:** referência com `NOME DO PILOTO`, `DESCRIÇÃO EXEMPLO`, `VELOCIDADE: 00` e posição dos campos claramente definida.  
**Esperado:** os campos aparecem nas posições da imagem, mas mostram **nome, descrição e velocidade reais** do personagem selecionado.  
**Prova:** selecionar dois personagens diferentes; os valores mudam sem alterar indevidamente o layout.

### Caso B — O usuário quer uma imagem literal

**Dado:** o usuário escolhe **Usar no projeto**.  
**Esperado:** comportamento atual preservado; a imagem é utilizada como asset na forma prevista, sem interpretação como wireframe e sem regressões.

### Caso C — Fidelidade e clipping

**Dado:** referência com título e moldura próxima.  
**Esperado:** mesma hierarquia e alinhamento do título, sem invasão de bordas com texto real de diferentes comprimentos.  
**Prova:** screenshots reais no viewport-alvo e em pelo menos mais uma resolução relevante.

### Caso D — Estados e segurança

**Dado:** troca de projeto, troca de sessão, patch concorrente ou recusa do usuário.  
**Esperado:** sem captura ou aplicação em contexto incorreto; sem sobrescrever mudanças novas; recusa não altera projeto oficial; histórico claro.

### Caso E — Limitações honestas

**Dado:** modelo sem visão, rota inacessível, captura falha, fonte indisponível ou dados ausentes.  
**Esperado:** indicar o que não foi comprovado e **não** afirmar que houve fidelidade máxima, comparação validada ou sucesso total.

---

## 7. Estratégia de recursos e modelos

- Nenhuma análise contínua da tela por padrão; execução **somente quando solicitada** ou durante a tarefa em andamento.
- Reutilizar validação determinística e geometria de DOM antes de invocar visão cara.
- Reaproveitar screenshots estáveis; evitar recomputar se referência, código, viewport e estado não mudaram.
- Limitar concorrência, tentativas, GPU/VRAM, tamanho de imagens e tempo de execução; permitir cancelamento.
- Disponibilidade do Qwen3-VL local encontrada na auditoria anterior **não equivale** a inferência testada; comprovar runtime e qualidade antes de depender dele.
- Envio multimodal pelo OpenCode depende do modelo/provedor selecionado; verificar suporte real.
- **Modelo sugerido para auditoria e desenho da integração:** Kimi — **High** se estiver disponível na instalação do OpenCode; para tarefas pequenas e testes, usar modelo mais econômico conforme disponibilidade. A escolha de modelo deve basear-se nos resultados reais da tarefa, não em nomes presumidos.
- A comparação geométrica e os testes automatizados devem continuar úteis mesmo sem um modelo visual disponível.

---

## 8. Segurança e preservação do trabalho existente

1. **Não apagar** o trabalho da antiga Visual QA (captura Windows, painel, testes e documentação) só por ter sido repriorizado.
2. A implementação antiga de captura Windows era experimental e **não teve validação funcional completa**; não presumir que esteja pronta.
3. **Não copiar** arquivos da `main` sobre a worktree Visual QA nem fazer merge/rebase/reset/stash/clean automaticamente. Primeiro analisar commits, alterações não commitadas, conflitos e política de preservação. O usuário deve autorizar qualquer migração ou consolidação.
4. A `main` havia recebido alterações locais mais recentes do que o commit base de `feature/visual-qa`; isso precisa ser revisitado com o estado **atual** do repositório, sem supor que o push anterior foi concluído.
5. Proteger os módulos **Usar no projeto**, associação a assets e o fluxo existente de anexos.
6. Não aplicar patches em trabalho oficial sem autorização vinculada a um diff; confirmar contexto, revisão e hashes.
7. Não alterar configurações globais do OpenCode, credenciais, worktrees alheias nem portas de outros projetos sem necessidade e consentimento.
8. Nenhum commit, push, merge, release, deploy ou atualização de aplicação sem autorização separada.
9. Registrar o que foi **implementado**, o que foi **testado realmente** e o que permanece **apenas planejado**.

---

## 9. Interface desejada

**Local principal:** aba **Mudar visual** do fluxo de anexos existente.

- **Referência visual**: usar a imagem como guia de layout e montar componentes com dados reais. Modo padrão proposto: **Fidelidade visual máxima**.
- **Usar no projeto**: manter o comportamento atual de uso literal do asset.
- Para Referência Visual: mostrar, quando disponível, alvo/rota e viewport, análise do modelo, indicador de processamento, comparação **Referência | Render real | Diferenças**, progresso de refinamento, limites e ações **Aprovar / Recusar**.
- Botão complementar **Verificar layout** para scan pontual de tela/rota acessível, sem observação contínua.
- Nunca exigir que o usuário descreva posição de todos os elementos quando essa informação já está na referência. Perguntar só por escolhas irredutivelmente ambíguas, quando necessário.

---

## 10. Definição de concluído

O trabalho estará concluído quando, numa página web suportada, a Normandy:

- [ ] Interpretar uma referência visual com placeholders sem confundir com conteúdo definitivo.
- [ ] Identificar componentes, bindings e assets reais do projeto.
- [ ] Montar a interface com dados reais nas **posições e proporções da imagem**.
- [ ] Preservar funcionalidades e o fluxo **Usar no projeto**.
- [ ] Renderizar a página e produzir screenshot real, no viewport pertinente.
- [ ] Comparar visualmente, apontar divergências e efetuar refinamentos controlados.
- [ ] Preservar estilos intencionais, verificar layout e responsividade.
- [ ] Demonstrar corretamente duas variações de dados dinâmicos.
- [ ] Aplicar somente alterações autorizadas, proteger mudanças concorrentes e oferecer reversão.
- [ ] Oferecer Scan Manual útil sem monitoramento contínuo.
- [ ] Manter isolamento entre projeto, worktree e sessão e consumo controlado.

**O alvo é a fidelidade visual máxima tecnicamente viável; não prometer identidade pixel a pixel quando há conteúdo real diferente da imagem ilustrativa.**

---

## 11. Primeiro prompt para a Normandy Criadora — Etapa 1/8, somente auditoria

**Modelo recomendado:** Kimi — **High**, se disponível.  
**Modo recomendado:** Plan/Read-only, quando suportado.  
**Pasta correta:** confirmar antes de trabalhar.  
**Especificação prioritária:** este documento v2.0.

> Normandy Criadora, leia integralmente `Normandy_Visual_QA_Roadmap_v2_Referencia_Visual.md`. Houve uma mudança explícita de prioridade: abandonar **por ora** o monitoramento contínuo como projeto principal e priorizar **Mudar visual → Referência visual**, no modo B de fidelidade máxima, **com dados reais e validação por screenshot verdadeiro**. A função **Usar no projeto** deve permanecer intacta.
>
> Execute somente a **ETAPA 1 — Auditoria e planejamento**. Localize o fluxo mais recente de anexos, os dois botões, os serviços multimodais, a identificação de componentes/fontes de dados e a prévia renderizada. Identifique claramente quais partes já existem e quais são as lacunas de mapeamento de placeholders para dados reais.
>
> Antes de propor mudanças, verifique o estado da `main` atual e de `feature/visual-qa`: essa worktree foi criada de um commit antigo e contém alterações locais de uma implementação experimental de captura de janelas. **Não sincronize, copie, altere nem apague nada nesta etapa**; proponha uma estratégia segura de reaproveitamento sem perda de trabalho.
>
> Entregue: (A) arquitetura e arquivos comprovados, (B) diagnóstico da falha atual de correspondência entre dados fictícios da imagem e dados reais do projeto, (C) plano não destrutivo para obter baseline atualizado, (D) plano da Etapa 2 com testes para duas variações reais de dados, (E) riscos e critérios de aceite.
>
> **Restrições:** somente leitura e relatório; não alterar arquivos, não executar correções, não instalar dependências, não criar worktrees ou branches, não fazer merge/reset/stash/clean, não fazer commit/push/publicação e não avançar automaticamente. Aguarde autorização.

---

## 12. Nota de migração a partir do roadmap v1.0

- **Preservados:** análise visual, correção frontend, prévia isolada, screenshots reais, comparação, QA, aprovação, reversão, histórico e isolamento por projeto.
- **Repriorizados:** a ação **Referência visual** passa a ser a entrada principal do fluxo; **Usar no projeto** permanece independente.
- **Retirados do caminho crítico:** observação contínua de janela, autorização de janela Windows, PrintWindow, detecção passiva de mudanças e notificações espontâneas. Podem voltar como iniciativa separada **somente se o usuário decidir**.
- **Novo foco indispensável:** placeholders da imagem são posições e funções de elementos; os dados reais vêm do projeto, e a fidelidade é verificada na renderização, não presumida pela IA.

**Princípio final:** a imagem dita o visual; o código e os dados reais ditam o conteúdo e o comportamento; screenshots verdadeiros e testes comprovam o resultado.
