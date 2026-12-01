package com.normandy.mobile.bridge;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.ConnectException;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.URL;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.SSLException;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "NormandyBridge")
public final class NormandyBridgePlugin extends Plugin {
    private static final String LOG_TAG = "NormandyBridge";
    private static final String KEY_ALIAS = "normandy.mobile.bridge.session.v1";
    private static final String PREFS = "normandy_mobile_bridge_secure_v1";
    private static final String SESSION_KEY = "encrypted_session";
    private static final String PENDING_REQUESTS_KEY = "encrypted_pending_requests";
    private static final Object PENDING_REQUESTS_LOCK = new Object();
    private static final int MAX_PENDING_REQUESTS = 16;
    private static final Pattern SESSION_COOKIE = Pattern.compile("(?:^|;\\s*)normandy_mobile_session=([A-Za-z0-9_-]{43})(?:;|$)");
    private static final Pattern BOOTSTRAP = Pattern.compile("^[A-Za-z0-9_-]{43}$");
    private static final Pattern REQUEST_ID = Pattern.compile("^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-4[a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$");
    private static final int CONNECT_TIMEOUT_MS = 8_000;
    private static final int READ_TIMEOUT_MS = 8_000;
    private static final int HISTORY_READ_TIMEOUT_MS = 30_000;
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final long MAX_RETRY_AFTER_SECONDS = 300;
    private static final ExecutorService IO = Executors.newFixedThreadPool(2, task -> {
        Thread thread = new Thread(task, "normandy-mobile-bridge");
        thread.setDaemon(true);
        return thread;
    });

    private static final class Session {
        final String origin;
        final String token;
        final String deviceId;
        final long expiresAtUnixMs;

        Session(String origin, String token, String deviceId, long expiresAtUnixMs) {
            this.origin = origin;
            this.token = token;
            this.deviceId = deviceId;
            this.expiresAtUnixMs = expiresAtUnixMs;
        }

        JSONObject json() throws Exception {
            return new JSONObject().put("origin", origin).put("token", token)
                    .put("deviceId", deviceId).put("expiresAtUnixMs", expiresAtUnixMs);
        }
    }

    @PluginMethod
    public void pair(PluginCall call) {
        IO.execute(() -> pairOnWorker(call));
    }

    private void pairOnWorker(PluginCall call) {
        String invitationUrl = call.getString("invitationUrl", "");
        try {
            if (invitationUrl.length() > 2_048) {
                call.reject("O convite excede o limite aceito.", "PAIR_INVITE_INVALID");
                return;
            }
            Uri invitation = Uri.parse(invitationUrl);
            String origin = validatedOrigin(invitation);
            if (!"/pair".equals(invitation.getPath()) || invitation.getQuery() != null) {
                call.reject("Use a URL HTTPS completa do convite QR da Normandy.", "PAIR_INVITE_INVALID");
                return;
            }
            String bootstrap = bootstrapFromFragment(invitation.getEncodedFragment());
            if (!BOOTSTRAP.matcher(bootstrap).matches()) {
                call.reject("O convite não contém um código de pareamento válido.", "PAIR_INVITE_INVALID");
                return;
            }

            JSONObject payload = new JSONObject().put("bootstrap", bootstrap);
            HttpResult result = request(origin, "/v1/pair/complete", "POST", null, payload.toString(), origin);
            if (result.status == 401) {
                call.reject("Convite inválido, expirado ou já utilizado.", "PAIR_HTTP_401");
                return;
            }
            if (result.status == 403) {
                call.reject("Origem HTTPS recusada.", "PAIR_HTTP_403");
                return;
            }
            if (result.status == 429) {
                call.reject("Limite temporário de tentativas.", "PAIR_HTTP_429");
                return;
            }
            if (result.status == 409) {
                call.reject("Limite de dispositivos pareados.", "PAIR_HTTP_409");
                return;
            }
            if (result.status != 201) {
                if (result.status == 404 || result.status == 405) {
                    call.reject("Endpoint de pareamento não encontrado.", "PAIR_HTTP_" + result.status);
                } else if (result.status >= 500) {
                    call.reject("Falha interna no Mobile Bridge.", "PAIR_HTTP_5XX");
                } else {
                    call.reject("O Mobile Bridge recusou o pareamento.", "PAIR_HTTP_" + result.status);
                }
                return;
            }

            JSONObject body;
            try {
                body = new JSONObject(result.body);
            } catch (Exception error) {
                call.reject("Resposta de pareamento inválida.", "PAIR_RESPONSE_INVALID");
                return;
            }
            String deviceId = body.optString("deviceId", "");
            long expiresAt = body.optLong("expiresAtUnixMs", 0);
            Matcher cookie = SESSION_COOKIE.matcher(result.setCookie == null ? "" : result.setCookie);
            if (!deviceId.matches("[A-Za-z0-9_-]{22}") || expiresAt <= System.currentTimeMillis() || !cookie.find()) {
                call.reject("Sessão recebida inválida.", "PAIR_RESPONSE_INVALID");
                return;
            }

            try {
                saveSession(new Session(origin, cookie.group(1), deviceId, expiresAt));
            } catch (Exception error) {
                call.reject("Falha ao guardar a sessão segura.", "PAIR_SESSION_STORE");
                return;
            }
            JSObject response = new JSObject();
            response.put("paired", true);
            response.put("deviceId", deviceId);
            response.put("expiresAtUnixMs", expiresAt);
            call.resolve(response);
        } catch (SocketTimeoutException error) {
            call.reject("Tempo de resposta esgotado.", "PAIR_TIMEOUT");
        } catch (UnknownHostException error) {
            call.reject("Host Tailscale não encontrado.", "PAIR_HOST");
        } catch (SSLException error) {
            call.reject("Certificado HTTPS Tailscale inválido.", "PAIR_TLS");
        } catch (ConnectException error) {
            call.reject("Conexão HTTPS recusada.", "PAIR_CONNECT");
        } catch (Exception error) {
            call.reject("Falha inesperada durante o pareamento HTTPS.", "PAIR_FAILED");
        }
    }

    @PluginMethod
    public void health(PluginCall call) {
        IO.execute(() -> healthOnWorker(call));
    }

    private void healthOnWorker(PluginCall call) {
        logRequestEvent("health", "plugin_call", "none", -1);
        Session session;
        try {
            session = loadSession();
        } catch (Exception error) {
            logRequestEvent("health", "session_load", error.getClass().getSimpleName(), -1);
            call.reject("O Android não conseguiu ler a sessão cifrada. A credencial local foi preservada.", "HEALTH_SECURE_STORE");
            return;
        }
        if (session == null) {
            logRequestEvent("health", "session_validation", "SessionMissing", -1);
            resolveHealth(call, "unpaired", false);
            return;
        }
        if (session.expiresAtUnixMs <= System.currentTimeMillis()) {
            // Keep the encrypted record for diagnosis; only the explicit forget action deletes it.
            logRequestEvent("health", "session_validation", "SessionExpired", -1);
            resolveHealth(call, "expired", false);
            return;
        }
        HttpResult result;
        try {
            result = request(session.origin, "/v1/health", "GET", session.token, null, session.origin);
        } catch (SocketTimeoutException error) {
            call.reject("Tempo esgotado ao consultar /v1/health via HTTPS.", "HEALTH_TIMEOUT");
            return;
        } catch (UnknownHostException error) {
            call.reject("O DNS Android não resolveu " + safeHost(session.origin) + " ao consultar /v1/health.", "HEALTH_HOST");
            return;
        } catch (SSLException error) {
            call.reject("O certificado HTTPS de " + safeHost(session.origin) + " falhou ao consultar /v1/health.", "HEALTH_TLS");
            return;
        } catch (ConnectException error) {
            call.reject("Conexão recusada por " + safeHost(session.origin) + " ao consultar /v1/health.", "HEALTH_CONNECT");
            return;
        } catch (Exception error) {
            call.reject("Falha HTTPS ao consultar /v1/health; a sessão local foi preservada.", "HEALTH_REQUEST");
            return;
        }
        if (result.status == 401) {
            // A failed health check must not silently erase the only local pairing credential.
            resolveHealth(call, "expired", false);
            return;
        }
        if (result.status == 429) {
            long retryAfter = result.retryAfterSeconds > 0 ? result.retryAfterSeconds : 5;
            call.reject("/v1/health respondeu HTTP 429; Retry-After=" + retryAfter + "s.", "HEALTH_HTTP_429");
            return;
        }
        if (result.status != 200) {
            call.reject("/v1/health respondeu HTTP " + result.status + "; a sessão local foi preservada.", "HEALTH_HTTP_" + result.status);
            return;
        }
        try {
            JSONObject body = new JSONObject(result.body);
            boolean healthy = body.optBoolean("healthy", false) && body.optInt("apiVersion", -1) == 1;
            logRequestEvent("health", "response_validation", "none", result.status);
            resolveHealth(call, "authenticated", healthy);
        } catch (Exception error) {
            logRequestEvent("health", "response_validation", error.getClass().getSimpleName(), result.status);
            call.reject("A resposta JSON de /v1/health não passou na validação.", "HEALTH_RESPONSE_INVALID");
        }
    }

    @PluginMethod
    public void catalog(PluginCall call) {
        requestJson(call, "/v1/catalog", "GET", null);
    }

    @PluginMethod
    public void context(PluginCall call) {
        requestJson(call, "/v1/context", "GET", null);
    }

    @PluginMethod
    public void history(PluginCall call) {
        requestJson(call, "/v1/history", "GET", null);
    }

    @PluginMethod
    public void submitMessage(PluginCall call) {
        String requestId = call.getString("requestId", "");
        Long contextRevision = positiveSafeInteger(call.getData().opt("contextRevision"));
        String text = call.getString("text", "");
        if (!REQUEST_ID.matcher(requestId).matches()) {
            call.reject("O identificador do envio móvel é inválido.", "MESSAGE_REQUEST_ID_INVALID");
            return;
        }
        if (contextRevision == null) {
            call.reject("A revisão do contexto móvel deve ser um inteiro positivo seguro.", "MESSAGE_REVISION_INVALID");
            return;
        }
        if (text.trim().isEmpty() || text.indexOf('\0') >= 0) {
            call.reject("A mensagem móvel está vazia ou contém um caractere inválido.", "MESSAGE_TEXT_INVALID");
            return;
        }
        if (text.getBytes(StandardCharsets.UTF_8).length > 12 * 1024) {
            call.reject("A mensagem móvel excede o limite de 12 KiB.", "MESSAGE_TEXT_TOO_LARGE");
            return;
        }
        try {
            JSONObject payload = new JSONObject()
                    .put("requestId", requestId)
                    .put("contextRevision", contextRevision)
                    .put("text", text);
            requestJson(call, "/v1/messages", "POST", payload.toString());
        } catch (Exception error) {
            call.reject("Não foi possível preparar o envio móvel.", "MESSAGE_INVALID");
        }
    }

    @PluginMethod
    public void messageStatus(PluginCall call) {
        String requestId = call.getString("requestId", "");
        if (!REQUEST_ID.matcher(requestId).matches()) {
            call.reject("O identificador do envio móvel é inválido.", "MESSAGE_INVALID");
            return;
        }
        requestJson(call, "/v1/requests/" + requestId, "GET", null);
    }

    @PluginMethod
    public void savePendingRequest(PluginCall call) {
        String requestId = call.getString("requestId", "");
        Long contextRevision = positiveSafeInteger(call.getData().opt("contextRevision"));
        JSObject target = call.getObject("target");
        if (!REQUEST_ID.matcher(requestId).matches() || contextRevision == null || !validPendingTarget(target)) {
            call.reject("A identidade persistida do envio móvel é inválida.", "PENDING_REQUEST_INVALID");
            return;
        }
        try {
            JSONObject record = new JSONObject()
                    .put("requestId", requestId.toLowerCase(Locale.ROOT))
                    .put("contextRevision", contextRevision)
                    .put("target", new JSONObject()
                            .put("instance", target.optString("instance"))
                            .put("projectId", target.optString("projectId"))
                            .put("worktreeId", target.optString("worktreeId"))
                            .put("sessionId", target.optString("sessionId"))
                            .put("modelProviderId", target.optString("modelProviderId"))
                            .put("modelId", target.optString("modelId"))
                            .put("modelVariant", target.isNull("modelVariant") ? JSONObject.NULL : target.optString("modelVariant")));
            synchronized (PENDING_REQUESTS_LOCK) {
                JSONArray requests = loadPendingRequests();
                JSONArray updated = new JSONArray();
                boolean replaced = false;
                for (int index = 0; index < requests.length(); index++) {
                    JSONObject current = requests.optJSONObject(index);
                    if (current == null) continue;
                    if (requestId.equalsIgnoreCase(current.optString("requestId", ""))) {
                        if (!samePendingIdentity(current, record)) {
                            call.reject("O RequestId persistido já pertence a outra conversa.", "PENDING_REQUEST_CONFLICT");
                            return;
                        }
                        updated.put(record);
                        replaced = true;
                    } else {
                        updated.put(current);
                    }
                }
                if (!replaced && updated.length() >= MAX_PENDING_REQUESTS) {
                    call.reject("O limite local de envios pendentes foi atingido.", "PENDING_REQUEST_CAPACITY");
                    return;
                }
                if (!replaced) updated.put(record);
                saveEncryptedJson(PENDING_REQUESTS_KEY, new JSONObject().put("requests", updated));
            }
            call.resolve(new JSObject().put("saved", true));
        } catch (Exception error) {
            call.reject("Não foi possível persistir com segurança a identidade do envio.", "PENDING_REQUEST_STORE");
        }
    }

    @PluginMethod
    public void pendingRequests(PluginCall call) {
        try {
            JSONArray requests;
            synchronized (PENDING_REQUESTS_LOCK) {
                requests = loadPendingRequests();
            }
            call.resolve(new JSObject().put("requests", requests));
        } catch (Exception error) {
            call.reject("Não foi possível ler os recibos móveis persistidos com segurança.", "PENDING_REQUEST_STORE");
        }
    }

    @PluginMethod
    public void clearPendingRequest(PluginCall call) {
        String requestId = call.getString("requestId", "");
        if (!REQUEST_ID.matcher(requestId).matches()) {
            call.reject("O identificador do envio móvel é inválido.", "PENDING_REQUEST_INVALID");
            return;
        }
        try {
            boolean removed = false;
            synchronized (PENDING_REQUESTS_LOCK) {
                JSONArray requests = loadPendingRequests();
                JSONArray updated = new JSONArray();
                for (int index = 0; index < requests.length(); index++) {
                    JSONObject current = requests.optJSONObject(index);
                    if (current == null) continue;
                    if (requestId.equalsIgnoreCase(current.optString("requestId", ""))) removed = true;
                    else updated.put(current);
                }
                if (removed) {
                    if (updated.length() == 0) removeEncryptedJson(PENDING_REQUESTS_KEY);
                    else saveEncryptedJson(PENDING_REQUESTS_KEY, new JSONObject().put("requests", updated));
                }
            }
            call.resolve(new JSObject().put("cleared", removed));
        } catch (Exception error) {
            call.reject("Não foi possível atualizar os recibos móveis persistidos.", "PENDING_REQUEST_STORE");
        }
    }

    @PluginMethod
    public void select(PluginCall call) {
        String projectId = call.getString("projectId", "");
        String worktreeId = call.getString("worktreeId", "");
        String sessionId = call.getString("sessionId");
        JSObject model = call.getObject("model");
        if (!safeId(projectId) || !safeId(worktreeId) || (sessionId != null && !safeId(sessionId))) {
            call.reject("O destino de projeto, worktree e sessão é inválido.");
            return;
        }
        try {
            JSONObject target = new JSONObject().put("projectId", projectId)
                    .put("worktreeId", worktreeId)
                    .put("sessionId", sessionId == null ? JSONObject.NULL : sessionId)
                    .put("model", model == null ? JSONObject.NULL : model);
            requestJson(call, "/v1/selection", "POST", target.toString());
        } catch (Exception error) {
            call.reject("Não foi possível selecionar o destino móvel.");
        }
    }

    @PluginMethod
    public void createSession(PluginCall call) {
        String projectId = call.getString("projectId", "");
        String worktreeId = call.getString("worktreeId", "");
        String title = call.getString("title", "").trim();
        int titleBytes = title.getBytes(StandardCharsets.UTF_8).length;
        JSObject model = call.getObject("model");
        String providerId = model == null ? "" : model.optString("providerId", "");
        String modelId = model == null ? "" : model.optString("modelId", "");
        Object variantValue = model == null ? null : model.opt("variant");
        String variant = variantValue == null || variantValue == JSONObject.NULL
                ? null : variantValue instanceof String ? (String) variantValue : "";
        if (!safeId(projectId) || !safeId(worktreeId) || title.isEmpty() || titleBytes > 160
                || title.chars().anyMatch(Character::isISOControl) || !safeModelValue(providerId) || !safeModelValue(modelId)
                || (variant != null && !safeModelValue(variant))) {
            call.reject("O destino, título ou modelo da nova conversa é inválido.", "SESSION_INVALID");
            return;
        }
        try {
            JSONObject payload = new JSONObject()
                    .put("projectId", projectId)
                    .put("worktreeId", worktreeId)
                    .put("title", title)
                    .put("model", new JSONObject()
                            .put("providerId", providerId)
                            .put("modelId", modelId)
                            .put("variant", variant == null ? JSONObject.NULL : variant));
            requestJson(call, "/v1/sessions", "POST", payload.toString());
        } catch (Exception error) {
            call.reject("Não foi possível preparar a criação da conversa.", "SESSION_INVALID");
        }
    }

    @PluginMethod
    public void deleteSession(PluginCall call) {
        String projectId = call.getString("projectId", "");
        String worktreeId = call.getString("worktreeId", "");
        String sessionId = call.getString("sessionId", "");
        if (!safeId(projectId) || !safeId(worktreeId) || !safeId(sessionId)) {
            call.reject("A exclusão exige a identidade exata de projeto, worktree e sessão.", "SESSION_DELETE_INVALID");
            return;
        }
        try {
            JSONObject payload = new JSONObject()
                    .put("projectId", projectId)
                    .put("worktreeId", worktreeId)
                    .put("sessionId", sessionId);
            requestJson(call, "/v1/sessions/delete", "POST", payload.toString());
        } catch (Exception error) {
            call.reject("Não foi possível preparar a exclusão da conversa.", "SESSION_DELETE_INVALID");
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        IO.execute(() -> disconnectOnWorker(call));
    }

    private void disconnectOnWorker(PluginCall call) {
        try {
            clearSession();
            JSObject response = new JSObject();
            response.put("disconnected", true);
            call.resolve(response);
        } catch (Exception error) {
            call.reject("Não foi possível remover a sessão móvel deste dispositivo.");
        }
    }

    private void requestJson(PluginCall call, String path, String method, String body) {
        IO.execute(() -> requestJsonOnWorker(call, path, method, body));
    }

    private void requestJsonOnWorker(PluginCall call, String path, String method, String body) {
        String route = routeClass(path);
        String stage = "session_load";
        HttpResult result = null;
        logRequestEvent(route, "plugin_call", "none", -1);
        try {
            Session session = loadSession();
            if (session == null || session.expiresAtUnixMs <= System.currentTimeMillis()) {
                logRequestEvent(route, "session_validation", session == null ? "SessionMissing" : "SessionExpired", -1);
                call.reject("A sessão móvel expirou ou não está pareada.");
                return;
            }
            stage = "http_request";
            result = request(session.origin, path, method, session.token, body, session.origin);
            if (result.status == 401) {
                call.reject("A sessão móvel expirou ou foi revogada.");
                return;
            }
            if (result.status == 429) {
                String retryAfter = result.retryAfterSeconds > 0 ? Long.toString(result.retryAfterSeconds) : "absent";
                String rateLimit = result.rateLimitScope == null ? "unknown" : result.rateLimitScope;
                Log.w(LOG_TAG, "route=" + route + " stage=rate_limit http_status=429 scope=" + rateLimit + " retry_after_s=" + retryAfter);
                String detail = result.retryAfterSeconds > 0
                        ? "Retry-After=" + result.retryAfterSeconds + "s"
                        : "Retry-After ausente; espera local de 5s";
                call.reject("Mobile Bridge HTTP 429; " + detail + ".", "BRIDGE_HTTP_429");
                return;
            }
            if (result.status == 409) {
                if ("/v1/context".equals(path)) {
                    JSObject unavailable = new JSObject();
                    unavailable.put("available", false);
                    call.resolve(unavailable);
                    return;
                }
                if ("/v1/sessions/delete".equals(path)) {
                    call.reject("Exclusão bloqueada: confirme projeto/worktree/sessão e verifique se o Desktop ou outro celular está usando a conversa.", "SESSION_DELETE_CONFLICT");
                    return;
                }
                if ("/v1/messages".equals(path)) {
                    String errorCode = "";
                    try { errorCode = new JSONObject(result.body).optString("errorCode", ""); }
                    catch (Exception ignored) { }
                    if ("sessionBusy".equals(errorCode)) {
                        call.reject("Esta conversa já tem um envio em andamento; aguarde o mesmo recibo antes de reenviar.", "MESSAGE_SESSION_BUSY");
                    } else if ("contextChanged".equals(errorCode)) {
                        call.reject("O contexto da conversa mudou. Atualize antes de enviar novamente.", "MESSAGE_CONTEXT_CHANGED");
                    } else if ("modelUnavailable".equals(errorCode)) {
                        call.reject("O modelo selecionado não está mais disponível para esta conversa.", "MESSAGE_MODEL_UNAVAILABLE");
                    } else if ("idempotencyConflict".equals(errorCode)) {
                        call.reject("Este RequestId já foi usado com outro conteúdo. Verifique o histórico antes de uma nova tentativa.", "MESSAGE_IDEMPOTENCY_CONFLICT");
                    } else {
                        call.reject("O catálogo ou contexto mudou. Atualize a Normandy Desktop e tente novamente.");
                    }
                    return;
                }
                call.reject("O catálogo ou contexto mudou. Atualize a Normandy Desktop e tente novamente.");
                return;
            }
            if (result.status == 423) {
                if ("/v1/sessions/delete".equals(path)) {
                    call.reject("A conversa tem uma tarefa ativa no OpenCode. Aguarde a conclusão; excluir não cancela a execução.", "SESSION_ACTIVE");
                    return;
                }
                call.reject("A sessão tem uma tarefa ativa. Aguarde a conclusão antes de continuar.", "SESSION_ACTIVE");
                return;
            }
            if (result.status == 404 && route.startsWith("message_status")) {
                call.reject("O Mobile Bridge não encontrou esse recibo; não reenviamos automaticamente.", "MESSAGE_STATUS_NOT_FOUND");
                return;
            }
            if (result.status < 200 || result.status >= 300) {
                call.reject("O Mobile Bridge recusou a solicitação.");
                return;
            }
            stage = "response_validation";
            if ("/v1/catalog".equals(path)) {
                JSONArray targets;
                JSONArray models;
                try {
                    Object catalogBody = new org.json.JSONTokener(result.body).nextValue();
                    if (catalogBody instanceof JSONArray) {
                        targets = (JSONArray) catalogBody;
                        models = new JSONArray();
                    } else if (catalogBody instanceof JSONObject) {
                        JSONObject parsed = (JSONObject) catalogBody;
                        targets = parsed.optJSONArray("targets");
                        models = parsed.optJSONArray("models");
                        if (targets == null || models == null || targets.length() > 2_000 || models.length() > 8_000) {
                            throw new Exception("Catalog shape invalid");
                        }
                    } else {
                        throw new Exception("Catalog root invalid");
                    }
                } catch (Exception error) {
                    logRequestEvent(route, stage, error.getClass().getSimpleName(), result.status);
                    call.reject("O catálogo retornado pela Normandy não passou na validação.");
                    return;
                }
                Log.i(LOG_TAG, "route=catalog response_target_count=" + targets.length() + " model_option_count=" + models.length() + " http_status=" + result.status);
                logRequestEvent(route, "response_validation", "none", result.status);
                JSObject catalog = new JSObject();
                catalog.put("targets", targets);
                catalog.put("models", models);
                call.resolve(catalog);
                return;
            }
            JSONObject response = new JSONObject(result.body);
            JSObject output = new JSObject();
            java.util.Iterator<String> keys = response.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                output.put(key, response.get(key));
            }
            call.resolve(output);
        } catch (Exception error) {
            if (!"http_request".equals(stage)) {
                logRequestEvent(route, stage, error.getClass().getSimpleName(), result == null ? -1 : result.status);
            }
            call.reject("Sem resposta HTTPS do Mobile Bridge. Confira a conexão Tailscale.");
        }
    }

    private static final class HttpResult {
        final int status;
        final String body;
        final String setCookie;
        final long retryAfterSeconds;
        final String rateLimitScope;
        HttpResult(int status, String body, String setCookie, long retryAfterSeconds, String rateLimitScope) {
            this.status = status;
            this.body = body;
            this.setCookie = setCookie;
            this.retryAfterSeconds = retryAfterSeconds;
            this.rateLimitScope = rateLimitScope;
        }
    }

    private HttpResult request(String origin, String path, String method, String token, String body, String requestOrigin) throws Exception {
        String route = routeClass(path);
        String stage = "url_parse";
        int status = -1;
        HttpURLConnection connection = null;
        try {
            URL url = new URL(origin + path);
            // Tailscale MagicDNS and HTTPS must use Android's VPN route directly, not an
            // ambient HTTP/PAC proxy that may resolve the private tailnet host elsewhere.
            stage = "open_connection";
            connection = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout("/v1/history".equals(path) || "/v1/sessions".equals(path) ? HISTORY_READ_TIMEOUT_MS : READ_TIMEOUT_MS);
            stage = "request_setup";
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Origin", requestOrigin);
            connection.setRequestProperty("Cache-Control", "no-store");
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setFixedLengthStreamingMode(bytes.length);
                stage = "request_body_write";
                try (java.io.OutputStream output = connection.getOutputStream()) {
                    output.write(bytes);
                }
            }
            stage = "dns_tcp_tls_http_headers";
            status = connection.getResponseCode();
            logRequestEvent(route, "http_response_headers", "none", status);
            stage = "http_response_body_read";
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String response = stream == null ? "" : readLimited(stream);
            return new HttpResult(status, response, connection.getHeaderField("Set-Cookie"),
                    parseRetryAfterSeconds(connection.getHeaderField("Retry-After")),
                    connection.getHeaderField("X-Normandy-Rate-Limit"));
        } catch (Exception error) {
            logRequestEvent(route, stage, error.getClass().getSimpleName(), status);
            throw error;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String routeClass(String path) {
        if ("/v1/health".equals(path)) return "health";
        if ("/v1/catalog".equals(path)) return "catalog";
        if ("/v1/context".equals(path)) return "context";
        if ("/v1/history".equals(path)) return "history";
        if ("/v1/sessions".equals(path) || "/v1/sessions/delete".equals(path)) return "session_management";
        if ("/v1/messages".equals(path)) return "messages";
        if ("/v1/selection".equals(path)) return "selection";
        if (path.startsWith("/v1/requests/")) return "message_status";
        if ("/v1/pair/complete".equals(path)) return "pair_complete";
        return "other";
    }

    private static void logRequestEvent(String route, String stage, String errorClass, int httpStatus) {
        String status = httpStatus < 0 ? "none" : String.valueOf(httpStatus);
        String message = "route=" + route + " stage=" + stage + " error_class=" + errorClass + " http_status=" + status;
        if ("none".equals(errorClass)) Log.i(LOG_TAG, message);
        else Log.w(LOG_TAG, message);
    }

    private static long parseRetryAfterSeconds(String value) {
        if (value == null || value.trim().isEmpty()) return 0;
        long seconds;
        try {
            seconds = Long.parseLong(value.trim());
        } catch (NumberFormatException ignored) {
            try {
                seconds = Duration.between(Instant.now(), ZonedDateTime.parse(value.trim(), DateTimeFormatter.RFC_1123_DATE_TIME).toInstant()).getSeconds();
            } catch (Exception invalidDate) {
                return 0;
            }
        }
        return seconds <= 0 ? 1 : Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
    }

    private static String safeHost(String origin) {
        Uri uri = Uri.parse(origin);
        String host = uri.getHost();
        return host == null ? "host Tailscale" : host;
    }

    private static String readLimited(InputStream stream) throws Exception {
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = input.read(buffer)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) throw new IllegalStateException("Response limit exceeded");
                output.write(buffer, 0, read);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String validatedOrigin(Uri uri) throws Exception {
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                || uri.getPort() < -1 || uri.getPort() > 65535) {
            throw new IllegalArgumentException("Invalid bridge URL");
        }
        String host = uri.getHost();
        if (!host.matches("[A-Za-z0-9.-]+") || host.startsWith(".") || host.endsWith(".")
                || !host.toLowerCase(Locale.ROOT).endsWith(".ts.net")) {
            throw new IllegalArgumentException("Invalid bridge host");
        }
        int port = uri.getPort();
        return "https://" + host.toLowerCase(Locale.ROOT) + (port == -1 || port == 443 ? "" : ":" + port);
    }

    private static String bootstrapFromFragment(String fragment) {
        if (fragment == null || fragment.length() > 256) return "";
        String value = fragment.startsWith("#") ? fragment.substring(1) : fragment;
        for (String part : value.split("&")) {
            int separator = part.indexOf('=');
            if (separator > 0 && "bootstrap".equals(Uri.decode(part.substring(0, separator)))) {
                return Uri.decode(part.substring(separator + 1));
            }
        }
        return "";
    }

    private static boolean safeId(String value) {
        return value != null && !value.isEmpty() && value.length() <= 128
                && value.matches("[A-Za-z0-9_-]+");
    }

    private static boolean safeModelValue(String value) {
        return value != null && !value.trim().isEmpty() && value.getBytes(StandardCharsets.UTF_8).length <= 160
                && value.chars().noneMatch(Character::isISOControl);
    }

    static Long positiveSafeInteger(Object value) {
        if (!(value instanceof Number)) return null;
        double numericValue = ((Number) value).doubleValue();
        if (!Double.isFinite(numericValue) || numericValue < 1
                || numericValue > 9_007_199_254_740_991d || numericValue != Math.rint(numericValue)) {
            return null;
        }
        long integerValue = ((Number) value).longValue();
        return (double) integerValue == numericValue ? integerValue : null;
    }

    private static boolean validPendingTarget(JSONObject target) {
        if (target == null || !"project".equals(target.optString("instance", ""))) return false;
        String projectId = target.optString("projectId", "");
        String worktreeId = target.optString("worktreeId", "");
        String sessionId = target.optString("sessionId", "");
        String providerId = target.optString("modelProviderId", "");
        String modelId = target.optString("modelId", "");
        Object variantValue = target.opt("modelVariant");
        String variant = variantValue == null || variantValue == JSONObject.NULL
                ? null : variantValue instanceof String ? (String) variantValue : "";
        return safeId(projectId) && safeId(worktreeId) && safeId(sessionId)
                && safeModelValue(providerId) && safeModelValue(modelId)
                && (variant == null || safeModelValue(variant));
    }

    private static boolean samePendingIdentity(JSONObject left, JSONObject right) throws Exception {
        if (left.getLong("contextRevision") != right.getLong("contextRevision")) return false;
        JSONObject leftTarget = left.getJSONObject("target");
        JSONObject rightTarget = right.getJSONObject("target");
        for (String key : new String[]{"instance", "projectId", "worktreeId", "sessionId", "modelProviderId", "modelId", "modelVariant"}) {
            Object leftValue = leftTarget.opt(key);
            Object rightValue = rightTarget.opt(key);
            if (leftValue == null) leftValue = JSONObject.NULL;
            if (rightValue == null) rightValue = JSONObject.NULL;
            if (leftValue == JSONObject.NULL ? rightValue != JSONObject.NULL : !leftValue.equals(rightValue)) return false;
        }
        return true;
    }

    private JSONArray loadPendingRequests() throws Exception {
        String encoded = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(PENDING_REQUESTS_KEY, null);
        if (encoded == null) return new JSONArray();
        JSONObject data = loadEncryptedJson(encoded);
        JSONArray requests = data.optJSONArray("requests");
        if (requests == null || requests.length() > MAX_PENDING_REQUESTS) {
            throw new IllegalStateException("Stored pending requests are invalid");
        }
        java.util.HashSet<String> ids = new java.util.HashSet<>();
        for (int index = 0; index < requests.length(); index++) {
            JSONObject request = requests.optJSONObject(index);
            if (request == null || !REQUEST_ID.matcher(request.optString("requestId", "")).matches()
                    || positiveSafeInteger(request.opt("contextRevision")) == null
                    || !validPendingTarget(request.optJSONObject("target"))
                    || !ids.add(request.optString("requestId", "").toLowerCase(Locale.ROOT))) {
                throw new IllegalStateException("Stored pending request identity is invalid");
            }
        }
        return requests;
    }

    private JSONObject loadEncryptedJson(String encoded) throws Exception {
        byte[] packed = Base64.decode(encoded, Base64.NO_WRAP);
        if (packed.length < 13) throw new IllegalStateException("Encrypted record is invalid");
        byte[] iv = new byte[12];
        byte[] encrypted = new byte[packed.length - iv.length];
        System.arraycopy(packed, 0, iv, 0, iv.length);
        System.arraycopy(packed, iv.length, encrypted, 0, encrypted.length);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(128, iv));
        return new JSONObject(new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8));
    }

    private void saveEncryptedJson(String key, JSONObject data) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secretKey());
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(data.toString().getBytes(StandardCharsets.UTF_8));
        byte[] packed = new byte[iv.length + encrypted.length];
        System.arraycopy(iv, 0, packed, 0, iv.length);
        System.arraycopy(encrypted, 0, packed, iv.length, encrypted.length);
        boolean stored = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(key, Base64.encodeToString(packed, Base64.NO_WRAP)).commit();
        if (!stored) throw new IllegalStateException("Encrypted record could not be persisted");
    }

    private void removeEncryptedJson(String key) throws Exception {
        boolean removed = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().remove(key).commit();
        if (!removed) throw new IllegalStateException("Encrypted record could not be removed");
    }

    private void resolveHealth(PluginCall call, String authState, boolean healthy) {
        JSObject result = new JSObject();
        result.put("authState", authState);
        result.put("authenticated", "authenticated".equals(authState));
        result.put("healthy", healthy);
        result.put("apiVersion", 1);
        call.resolve(result);
    }

    private Session loadSession() throws Exception {
        String encoded = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(SESSION_KEY, null);
        if (encoded == null) return null;
        byte[] packed = Base64.decode(encoded, Base64.NO_WRAP);
        if (packed.length < 13) throw new IllegalStateException("Stored session is invalid");
        byte[] iv = new byte[12];
        byte[] encrypted = new byte[packed.length - iv.length];
        System.arraycopy(packed, 0, iv, 0, iv.length);
        System.arraycopy(packed, iv.length, encrypted, 0, encrypted.length);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(128, iv));
        JSONObject data = new JSONObject(new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8));
        String origin = data.optString("origin", "");
        String token = data.optString("token", "");
        String deviceId = data.optString("deviceId", "");
        long expires = data.optLong("expiresAtUnixMs", 0);
        Uri uri = Uri.parse(origin);
        if (!origin.equals(validatedOrigin(uri)) || !token.matches("[A-Za-z0-9_-]{43}")
                || !deviceId.matches("[A-Za-z0-9_-]{22}")) throw new IllegalStateException("Stored session is invalid");
        return new Session(origin, token, deviceId, expires);
    }

    private void saveSession(Session session) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secretKey());
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(session.json().toString().getBytes(StandardCharsets.UTF_8));
        byte[] packed = new byte[iv.length + encrypted.length];
        System.arraycopy(iv, 0, packed, 0, iv.length);
        System.arraycopy(encrypted, 0, packed, iv.length, encrypted.length);
        boolean stored = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(SESSION_KEY, Base64.encodeToString(packed, Base64.NO_WRAP)).commit();
        if (!stored) throw new IllegalStateException("Session could not be persisted");
    }

    private SecretKey secretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        java.security.Key existing = keyStore.getKey(KEY_ALIAS, null);
        if (existing instanceof SecretKey) return (SecretKey) existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }

    private void clearSession() {
        SharedPreferences preferences = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        preferences.edit().remove(SESSION_KEY).commit();
    }
}
