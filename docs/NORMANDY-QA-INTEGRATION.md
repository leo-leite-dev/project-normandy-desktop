# Normandy QA — Desktop/OpenRP bridge

The Normandy Desktop bridge is a native Rust sender from the existing `TaskCoordinator` and OpenCode SSE watcher to the OpenRP local Worker contract in `docs/NORMANDY-QA-BRIDGE.md` in the `openrp-qa` worktree. It does not create an agent, issue prompts, inspect tool output, or poll OpenCode. A separate, explicitly exposed local MCP tool can order one allowlisted NPC destination while an authorized project operation is active.

## Source and scope

- `emit_task_operation` publishes lifecycle changes from the native coordinator.
- `start_session_event_watch` publishes the already-correlated, sanitized SSE activity after `TaskCoordinator::observe_event` accepts it.
- Only the explicitly linked project/worktree and canonical directory are emitted. Personal sessions and other projects/worktrees are ignored. The directory is used for local validation and is not included in bridge payloads.
- Confirmed terminal `TaskOperation.result` becomes the bridge result. `unconfirmed`, stale, or uncorrelated terminal events never become a successful result.
- Runtime payloads are reduced to protocol IDs, state, allowlisted activity status/kind, and a bounded tool name. Text deltas, prompts, task descriptions, paths, commands, tool output, errors and provider credentials are not sent.

## State mapping

- No active scoped operation or a confirmed terminal result: `inativa`.
- Preparing, waiting, reconciling or otherwise ambiguous active work: `inspecionando`.
- A correlated active shell activity: `testando`.
- A correlated active `write`, `edit`, `patch` or `apply_patch` activity: `corrigindo`.
- Other correlated tools: `inspecionando`.

TaskCoordinator operation updates and SSE activities are serialized through one bounded native sender. The existing OpenCode SSE reconnect remains the activity source; a 10-second heartbeat only renews the bridge lease. Reconnection reads one authoritative bridge snapshot and re-publishes current in-memory operations/results with fresh event IDs. The OpenRP server remains authoritative for NPC state and checkpoints.

## Local setup

The Desktop Settings panel binds one registered project/worktree to an HTTP IP-loopback endpoint and a 32-byte token. The token is entered in a masked field, written only by Rust to the Windows Credential Manager under an app-and-project-specific target, never read back to the WebView, and removed when the bridge is disabled. The non-secret endpoint and worktree binding live in the app configuration directory. OpenRP's `.dev.vars` must separately enable `NORMANDY_QA_BRIDGE_ENABLED=true` and contain the same token; production remains disabled.

## Phase 3B — real gameplay screenshot

The **Capturar OpenRP e analisar** action reuses that saved native credential. Rust submits `POST /api/normandy-qa/capture/request`, polls only `GET /api/normandy-qa/capture/{requestId}`, handles pending/occupied/expired/disabled/transport states, and accepts only a bounded PNG marked `X-Normandy-Capture-Source: game-renderer`. It validates PNG signature, IHDR dimensions (1–8192) and a 4 MB size limit before returning bytes over Tauri IPC. The token is never exposed to game-page JavaScript or the WebView.

The UI is enabled only for the linked project/worktree while the bridge is connected and a model is selected. The captured bytes enter the existing project visual-analysis flow with the selected model and active project session. The original image and analysis report are prepared in that session for the user to review before sending to the OpenCode agent; no model/provider fallback is performed.

## Phase 4 — MCP navigation to blackjack-table

The managed project OpenCode process receives an ephemeral `OPENCODE_CONFIG_CONTENT` overlay that preserves existing MCP servers and adds a local stdio MCP server. The child process relays only `destinationId=blackjack-table` and OpenCode's `_meta["ai.opencode/sessionID"]` through a randomly named Windows pipe. The native relay rejects remote pipe clients and requires the MCP process to be a descendant of the managed OpenCode PID. Rust also requires an active TaskCoordinator operation for that exact session and the QA Bridge's configured ProjectId, WorktreeId and canonical directory before using the saved Windows Credential Manager token.

Rust sends `POST /api/normandy-qa/navigate` with a fresh request ID and the fixed destination, then polls only the authenticated `/api/normandy-qa/bridge` snapshot. It accepts terminal completion only for the matching request ID and destination, and only `arrived`, `blocked` or `failed` are terminal. The client observation deadline is 120 seconds; expiry does not imply cancellation of Worker movement. Worker-provided message text is not returned to the model.

Implementation status (2026-11-27): targeted Rust tests cover MCP configuration preservation, session-ID validation and navigation snapshot correlation. The QA Bridge DEV profile was observed as unconfigured/disconnected, so no live Worker request or model inference was run. End-to-end MCP process discovery, named-pipe relay and gameplay result remain unvalidated in a running Normandy DEV instance.

## Validation record

Rust unit tests validate safe state mapping, tool/text redaction, terminal confirmation and project/worktree filtering. A local isolated Worker and a separate Tauri QA identity were also connected using a randomly generated, in-memory token. A native TaskCoordinator preparation record reached OpenRP as `inspecionando`, and `opencode_auto_watch_session` returned after connecting to the real SSE transport. No RuntimeEvent fixture was injected.

Phase 3B implementation validation: Desktop TypeScript typecheck and the Rust PNG-boundary test passed. The full authenticated screenshot→analysis flow remains **not validated end-to-end**: at the time of integration, `GET http://127.0.0.1:8787/api/status` reported zero gameplay players, and no client with F8 active was available. No screenshot or visual-model inference was run, and no client/server process was reloaded to manufacture a test state.

The isolated QA profile had no configured, authenticated default model, so no model request or AI tool activity was submitted. The probe created the operation through a native command rather than the Chat send path; `monitoringReady` therefore remained false and no correlated RequestId activity/result was produced. The live run proves the authenticated Desktop-native-to-OpenRP transport and initial scoped state transition, but not an actual model request, TaskCoordinator event produced by a real chat submission, final result, or live shell/write activity. It did not fall back to another model or copy provider credentials. No production Worker, main worktree, or other project context was used.

Real Tauri QA screenshots: `screenshots/normandy-qa-bridge/desktop-final.png` and `screenshots/normandy-qa-bridge/mobile-final.png`.


## Roteiro de validação real OpenRP — preparado, ainda não executado

1. Confirmar o caminho/worktree OpenRP autorizados e ler seus AGENTS.md aplicáveis antes de qualquer acesso.
2. Usar perfil Tauri QA dedicado e worktree OpenRP exata; manter Worker HTTP em IP loopback, habilitado apenas localmente, sem alterar configuração de produção.
3. Configurar o token pela UI mascarada e validar status nativo conectado e correspondência ProjectId/WorktreeId, sem expor a credencial no WebView/logs.
4. Com Worker e cliente F8 ativos, validar primeiro somente a captura PNG via IPC: origem, IHDR, limites e RequestId. Não enviar a imagem ao modelo nesta etapa.
5. A análise exige autorização separada de inferência: confirmar provedor/modelo/variante, sessão e worktree explicitamente selecionados; confirmar resposta ligada ao user RequestId, terminal idle/succeeded e SessionId exatos. Não executar ferramentas nem alterar arquivos OpenRP.
6. Fechar a janela QA criada e verificar apenas processos/portas iniciados pela própria validação.

A etapa 4 depende de Worker/OpenRP e cliente F8 ativos. A etapa 5 pode consumir créditos e requer autorização explícita no momento da execução. Nenhuma etapa deste roteiro foi executada nesta revisão.
