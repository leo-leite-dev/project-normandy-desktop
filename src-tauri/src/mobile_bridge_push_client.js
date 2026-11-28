(() => {
  const button = document.getElementById('orchestrator-notifications');
  const status = document.getElementById('orchestrator-push-status');
  if (!button || !status) return;

  let audioContext = null;
  let lastAlertId = null;
  let activeSubscription = false;
  let workerRegistration = null;
  let pushConfig = null;
  let currentSubscription = null;
  let pushPreparePromise = null;
  let lastSyncedEndpoint = null;

  function bytesFromBase64Url(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{40,100}$/.test(value)) throw new Error('Chave Push inválida.');
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
    return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  }

  function base64UrlFromBytes(value) {
    return btoa(String.fromCharCode(...new Uint8Array(value)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function isApprovalTarget(value) {
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
    return value && typeof value === 'object' && uuid.test(value.approvalId)
      && uuid.test(value.runId) && typeof value.stageId === 'string' && /^[\w-]{1,64}$/.test(value.stageId);
  }

  async function request(path, options = {}) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      return await fetch(path, { ...options, credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function registration() {
    if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      throw new Error('Este navegador não oferece Web Push em uma origem segura; a central seguirá disponível enquanto aberta.');
    }
    const installed = await navigator.serviceWorker.register('/service-worker.js', { scope: '/' });
    return navigator.serviceWorker.ready.then(() => installed);
  }

  async function saveSubscription(subscription) {
    const response = await request('/v1/push/subscription', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription.toJSON()),
    });
    if (response.status === 401) throw new Error('A sessão móvel expirou antes de salvar a inscrição Web Push.');
    if (!response.ok) throw new Error('O Desktop não confirmou o registro Web Push deste dispositivo.');
    lastSyncedEndpoint = subscription.endpoint;
  }

  async function preparePush() {
    if (pushReady()) return;
    if (pushPreparePromise) return pushPreparePromise;
    pushPreparePromise = (async () => {
      workerRegistration = await registration();
      const response = await request('/v1/push/config');
      if (response.status === 401) throw new Error('A sessão móvel expirou. Pareie novamente antes de ativar Web Push.');
      if (!response.ok) throw new Error('O Desktop não disponibilizou Web Push; a aprovação continua funcionando por polling enquanto aberta.');
      const config = await response.json();
      if (config?.available !== true || typeof config.applicationServerKey !== 'string' || typeof config.subscribed !== 'boolean') {
        throw new Error('A configuração Web Push do Desktop é inválida.');
      }
      bytesFromBase64Url(config.applicationServerKey);
      pushConfig = config;
      currentSubscription = await workerRegistration.pushManager.getSubscription();
      if (currentSubscription) {
        const oldKey = currentSubscription.options?.applicationServerKey;
        if (oldKey && base64UrlFromBytes(oldKey) !== pushConfig.applicationServerKey) {
          activeSubscription = false;
          status.textContent = 'A chave Push do Desktop mudou. Toque para remover a inscrição antiga e confirme outra vez para criar a nova.';
          button.textContent = 'Atualizar inscrição Web Push';
          return;
        }
        if (lastSyncedEndpoint !== currentSubscription.endpoint || !config.subscribed) await saveSubscription(currentSubscription);
        activeSubscription = true;
        button.textContent = 'Desativar alerta mesmo com a página fechada';
        status.textContent = 'Alertas Web Push ativos neste dispositivo.';
      } else {
        activeSubscription = false;
        button.textContent = 'Ativar alerta mesmo com a página fechada';
        if (config.subscribed) status.textContent = 'O Desktop tem uma inscrição antiga deste dispositivo; toque para atualizar Web Push neste navegador.';
      }
    })().finally(() => { pushPreparePromise = null; });
    return pushPreparePromise;
  }

  function pushReady() {
    return workerRegistration !== null && pushConfig !== null;
  }

  async function unlockSound() {
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) return false;
    try {
      if (!audioContext) audioContext = new AudioContextType();
      if (audioContext.state === 'suspended') await audioContext.resume();
      return audioContext.state === 'running';
    } catch { audioContext = null; return false; }
  }

  function playApprovalTone() {
    if (!audioContext || audioContext.state !== 'running') return;
    try {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const start = audioContext.currentTime;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, start);
      oscillator.frequency.setValueAtTime(660, start + 0.16);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.35);
    } catch { /* Web Audio can be suspended by browser policy; visual alert remains active. */ }
  }

  async function syncBrowserSubscription() {
    try {
      await preparePush();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Web Push indisponível; a página continuará consultando aprovações enquanto aberta.';
    }
  }

  async function requestPermissionAndPrepare(permissionPromise, soundPromise) {
    try {
      const permission = await permissionPromise;
      await soundPromise;
      if (permission !== 'granted') throw new Error('Permita notificações neste navegador para ativar alertas com a página fechada.');
      await preparePush();
      if (!activeSubscription) status.textContent = 'Permissão concedida. Toque novamente para concluir a inscrição Web Push.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Não foi possível preparar Web Push.';
    } finally { button.disabled = false; }
  }

  function prepareSubscriptionFromGesture(soundPromise) {
    if (!pushReady() || !workerRegistration) {
      button.disabled = true;
      void soundPromise.then(preparePush).then(() => {
        if (!activeSubscription) status.textContent = 'Web Push preparado. Toque novamente para concluir a inscrição.';
      }).catch((error) => {
        status.textContent = error instanceof Error ? error.message : 'Não foi possível preparar Web Push.';
      }).finally(() => { button.disabled = false; });
      return;
    }

    const previousKey = currentSubscription?.options?.applicationServerKey;
    if (currentSubscription && previousKey && base64UrlFromBytes(previousKey) !== pushConfig.applicationServerKey) {
      button.disabled = true;
      void (async () => {
        const response = await request('/v1/push/subscription', { method: 'DELETE' });
        if (!response.ok) throw new Error('O Desktop não confirmou a remoção da inscrição antiga.');
        await currentSubscription.unsubscribe();
        currentSubscription = null;
        lastSyncedEndpoint = null;
        activeSubscription = false;
        status.textContent = 'Inscrição anterior removida. Toque novamente para criar a inscrição vinculada à chave VAPID atual.';
      })().catch((error) => {
        status.textContent = error instanceof Error ? error.message : 'Não foi possível atualizar a inscrição Web Push.';
      }).finally(() => { button.disabled = false; });
      return;
    }

    let subscriptionPromise;
    try {
      subscriptionPromise = workerRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: bytesFromBase64Url(pushConfig.applicationServerKey),
      });
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'O navegador recusou a inscrição Web Push.';
      return;
    }
    button.disabled = true;
    void Promise.all([subscriptionPromise, soundPromise]).then(async ([subscription]) => {
      currentSubscription = subscription;
      await saveSubscription(subscription);
      activeSubscription = true;
      button.textContent = 'Desativar alerta mesmo com a página fechada';
      status.textContent = 'Alertas Web Push ativos. Cada notificação abre a aprovação correlacionada; nenhuma resposta é enviada automaticamente.';
    }).catch(async (error) => {
      status.textContent = error instanceof Error ? error.message : 'Não foi possível ativar Web Push.';
      if (currentSubscription) await currentSubscription.unsubscribe().catch(() => false);
      currentSubscription = null;
      activeSubscription = false;
    }).finally(() => { button.disabled = false; });
  }

  function enableSubscriptionFromGesture() {
    const soundPromise = unlockSound();
    if (!('Notification' in window)) {
      button.disabled = true;
      void soundPromise.then((available) => { status.textContent = available
        ? 'Som ativado para alertas com a página aberta; este navegador não oferece notificações do sistema.'
        : 'Este navegador não oferece áudio/notificações; o cartão visual continua disponível enquanto a página está aberta.'; })
        .finally(() => { button.disabled = false; });
      return;
    }
    const appleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    if (appleMobile && !standalone) throw new Error('No iPhone/iPad, adicione o Normandy Mobile Bridge à Tela de Início antes de ativar Web Push.');
    if (Notification.permission === 'default') {
      const permissionPromise = Notification.requestPermission();
      button.disabled = true;
      void requestPermissionAndPrepare(permissionPromise, soundPromise);
      return;
    }
    if (Notification.permission !== 'granted') throw new Error('Permita notificações neste navegador para ativar alertas com a página fechada.');
    prepareSubscriptionFromGesture(soundPromise);
  }

  async function disableSubscription() {
    const worker = await navigator.serviceWorker.getRegistration('/');
    const subscription = await worker?.pushManager.getSubscription();
    if (!subscription) {
      activeSubscription = false;
      button.textContent = 'Ativar alerta mesmo com a página fechada';
      return;
    }
    const response = await request('/v1/push/subscription', { method: 'DELETE' });
    if (response.status === 401) throw new Error('A sessão móvel expirou; a inscrição não foi removida do Desktop.');
    if (!response.ok) throw new Error('O Desktop não confirmou a remoção da inscrição Web Push.');
    await subscription.unsubscribe();
    activeSubscription = false;
    button.textContent = 'Ativar alerta mesmo com a página fechada';
    status.textContent = 'Web Push desativado neste dispositivo. Alertas continuam enquanto a página estiver aberta.';
  }

  button.addEventListener('click', () => {
    button.disabled = true;
    if (activeSubscription) {
      void disableSubscription().catch((error) => {
        status.textContent = error instanceof Error ? error.message : 'Não foi possível desativar Web Push.';
      }).finally(() => { button.disabled = false; });
      return;
    }
    try { enableSubscriptionFromGesture(); }
    catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Não foi possível configurar os alertas.';
      button.disabled = false;
    }
  });

  window.addEventListener('normandy:approval-arrival', (event) => {
    const target = event.detail;
    if (!isApprovalTarget(target) || target.approvalId === lastAlertId) return;
    lastAlertId = target.approvalId;
    playApprovalTone();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'normandy:open-approval' && isApprovalTarget(event.data.target)) {
        window.dispatchEvent(new CustomEvent('normandy:push-approval-target', { detail: event.data.target }));
      }
    });
    window.addEventListener('normandy:mobile-authenticated', () => { void syncBrowserSubscription(); });
    void navigator.serviceWorker.getRegistration('/').then(async (current) => {
      if (current) currentSubscription = await current.pushManager.getSubscription();
    }).catch(() => undefined);
  }
})();
