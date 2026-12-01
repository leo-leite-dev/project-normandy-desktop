# Perfil de modelagem veicular — Normandy Estúdio 3D

Este diretório mantém o conhecimento validado das etapas P0–P4 para preparar modelos de veículos no Estúdio 3D. O objetivo é registrar capacidades reais, evidências, limitações e próximos gates sem confundir uma estrutura visual com física ou compatibilidade em jogo.

## Estado das etapas

| Etapa | Estado | Escopo registrado |
|---|---|---|
| P0 | **Implementada e validada visualmente em Tauri real** | Hierarquia de componentes vinculada a nós reais de GLB; transforms independentes, pivôs e persistência por Asset ID. Gate aprovado com GLB de teste de carroceria e quatro rodas. |
| P1 | **Implementada e validada em Tauri real com perfil externo de teste** | Perfil JSON externo somente leitura, associações roda→ponto de montagem, centro/pivô/eixo, bounds/posicionamento/escala e varredura contínua conservadora de folgas no curso. Nenhum parâmetro físico é alterado. Validação usa contrato mecânico sintético, não um perfil Motor Rock de produção. |
| P2 | **Implementada e validada em Tauri real** | Round-trip GLB 2.0 como nova versão content-addressed, com `extras` P2 versionados, comparação estrutural/geométrica/material e preservação do vínculo P1. GLB fonte não é sobrescrito. Fixture Tauri sintético sem texturas. |
| P3 | **Pendente — alvo corrigido para RIFFSHOT RACING V2 em P3H** | `etapas/P3A.md`–`P3G.md` preservam as evidências anteriores; P3H identifica a build `main` encontrada, a ausência de build `feature/vehicles-3d`, as coincidências estáticas do parser/cadastro/assets e os itens que exigem revalidação em runtime V2. Os testes antigos de Motor Rock 1.2.0 são históricos, não validação do destino oficial. |
| P4 | **Pendente — escopo e validação futuros** | Nenhuma funcionalidade está registrada como concluída. Definir o escopo somente com contrato, implementação e evidência próprios. |

O perfil é uma base de conhecimento, não uma certificação do veículo para um motor de jogo. P0 não comprova compatibilidade com Motor Rock, exportação, animação, folgas de suspensão, física ou gameplay. P1 valida o schema neutro e um perfil sintético em Tauri; não importa arquivos Motor Rock nem valida um veículo ou perfil de produção. P2 foi exercitada em um GLB veicular sintético sem texturas; isso não certifica o catálogo de GLB nem uma integração de jogo.

## Etapas

- [`etapas/P0.md`](etapas/P0.md) — capacidades, arquitetura, validação real, evidências, limites e princípios reutilizáveis.
- [`etapas/P1.md`](etapas/P1.md) — perfil mecânico externo, validações geométricas, resultados Tauri, limitações e evidências.
- [`etapas/P2.md`](etapas/P2.md) — round-trip GLB, contrato de metadados versionados, comparação e evidências Tauri.
- [`etapas/P3A.md`](etapas/P3A.md) — proposta documental de contrato para futura integração visual com Motor Rock; não implementada nem validada em runtime.
- `etapas/P3.md` e `etapas/P4.md` — criar após as respectivas etapas serem implementadas e validadas; não registrar como concluídas por planejamento ou por contrato ainda não exercitado.

## Limite arquitetural permanente

O Estúdio 3D prepara geometria visual e metadados estruturais verificáveis. O perfil mecânico do destino deve ser uma fonte externa explicitamente selecionada, versionada e somente leitura neste fluxo. O adaptador Motor Rock/RIFFSHOT permanece separado e é responsável por interpretar seu contrato específico.

Não inferir nem modificar massa, centro de massa, collider, raio/ponto de contato das rodas, suspensão, direção, transmissão, aderência, danos, armas, IA ou saves a partir do GLB. Não implementar PhysX/Motor Rock no modelador universal. Incompatibilidades devem gerar alertas e dados para decisão humana; nunca correção automática de parâmetros físicos.

## Padrão obrigatório para registrar P1–P4

Cada etapa deve ser documentada em `etapas/Pn.md`, usando o modelo abaixo. Manter evidências existentes no lugar original e criar links relativos; não duplicar screenshots, GLBs ou Assets sem necessidade.

1. **Identificação:** etapa, data, branch/commit de referência quando disponível e estado (`planejada`, `em implementação`, `bloqueada`, `implementada`, `validada`).
2. **Objetivo e limites:** requisitos incluídos e explicitamente excluídos; registrar o que permanece fora da etapa.
3. **Capacidades implementadas:** comportamento observável e condições; separar implementação de validação.
4. **Arquitetura e contratos:** módulos, dados de entrada/saída, armazenamento, perfil/Asset IDs, confiança e fronteiras com o adaptador.
5. **Arquivos relevantes:** caminhos do código, testes, configuração e documentação alterados.
6. **Validação automatizada:** comando literal, número/resultado dos testes, typecheck/build quando aplicáveis, avisos e falhas. Não declarar como executado um comando sem saída/evidência.
7. **Validação real:** ambiente e versões; aplicativo/runtime real ou simulado; fixtures, perfil isolado, comandos manuais, medições e resultado. Para alteração visual, incluir capturas reais do aplicativo e distingui-las de previews/mocks.
8. **Evidências:** links relativos a relatórios/logs/capturas já existentes. Não expor credenciais nem substituir evidência por screenshots de fixtures quando o requisito exigir runtime real.
9. **Limitações e pendências:** incompatibilidades, formatos não cobertos, tolerâncias ainda não justificadas e gates não executados.
10. **Conhecimento reutilizável:** regras universais verificadas; separar claramente pressupostos específicos de cada destino.
11. **Preservação:** indicar se GLB-fonte, Asset IDs, perfis, parâmetros externos e outros dados permaneceram intactos.
12. **Próximo gate:** critério objetivo para iniciar a etapa seguinte; etapas futuras permanecem pendentes até cumprimento desse critério.

Uma etapa só recebe estado **validada** quando as verificações exigidas pelo seu risco foram executadas e as evidências sustentam as afirmações. Testes simulados, código presente, metadados salvos e visualização de garagem não provam por si só equivalência mecânica ou gameplay.
