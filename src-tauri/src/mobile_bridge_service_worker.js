const approvalIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function validTarget(value) {
  return value && typeof value === 'object'
    && approvalIdPattern.test(value.approvalId)
    && approvalIdPattern.test(value.runId)
    && typeof value.stageId === 'string'
    && /^[\w-]{1,64}$/.test(value.stageId);
}

function approvalUrl(target) {
  const url = new URL('/pair', self.location.origin);
  url.hash = new URLSearchParams({
    approval: target.approvalId,
    runId: target.runId,
    stageId: target.stageId,
  }).toString();
  return url.href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const configResponse = await fetch('/v1/push/config', { credentials: 'same-origin', cache: 'no-store' });
    if (!configResponse.ok) return;
    const config = await configResponse.json();
    if (config?.available !== true || typeof config.applicationServerKey !== 'string') return;
    const base64 = config.applicationServerKey.replace(/-/g, '+').replace(/_/g, '/')
      + '='.repeat((4 - (config.applicationServerKey.length % 4)) % 4);
    const applicationServerKey = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    await fetch('/v1/push/subscription', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription.toJSON()),
    });
  })().catch(() => undefined));
});

self.addEventListener('push', (event) => {
  let payload;
  try { payload = event.data?.json(); } catch { return; }
  if (payload?.type !== 'orchestratorApproval' || !validTarget(payload)) return;

  const target = {
    approvalId: payload.approvalId,
    runId: payload.runId,
    stageId: payload.stageId,
  };
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visible = windows.find((client) => client.visibilityState === 'visible' && new URL(client.url).origin === self.location.origin);
    if (visible) {
      visible.postMessage({ type: 'normandy:open-approval', target });
    }
    await self.registration.showNotification('Normandy · aprovação necessária', {
      body: 'Há uma decisão do AI Orchestrator aguardando. Toque para abrir a solicitação correspondente.',
      icon: '/normandy-app-icon.png',
      badge: '/normandy-app-icon.png',
      tag: `approval-${target.approvalId}`,
      renotify: false,
      silent: Boolean(visible),
      requireInteraction: true,
      data: target,
      actions: [{ action: 'open', title: 'Abrir aprovação' }],
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data;
  if (!validTarget(target)) return;
  const destination = approvalUrl(target);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      try {
        const navigated = await existing.navigate(destination);
        if (navigated) { await navigated.focus(); return; }
      } catch { /* fall back to opening the authenticated pairing page */ }
    }
    await self.clients.openWindow(destination);
  })());
});
