const updateInterval = 60 * 60 * 1000;

async function registerWorker() {
  try {
    const workerUrl = new URL('./sw.js', import.meta.url);
    const registration = await navigator.serviceWorker.register(workerUrl, { updateViaCache: 'none' });
    let lastCheck = Date.now();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < updateInterval) return;
      lastCheck = Date.now();
      // A new worker takes over in the background. An open form is never reloaded.
      registration.update().catch(() => {});
    });
  } catch {
    // Storage restrictions and older browsers can still use the online app.
  }
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  if (document.readyState === 'complete') {
    void registerWorker();
  } else {
    window.addEventListener('load', registerWorker, { once: true });
  }
}
