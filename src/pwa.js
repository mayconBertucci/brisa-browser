"use strict";

(() => {
  let deferredPrompt = null;
  const installButton = document.querySelector("#install-app");

  if (installButton) {
    installButton.hidden = true;
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      deferredPrompt = event;
      installButton.hidden = false;
    });
    installButton.addEventListener("click", async () => {
      if (!deferredPrompt) return;
      const promptEvent = deferredPrompt;
      deferredPrompt = null;
      installButton.hidden = true;
      try {
        await promptEvent.prompt();
        await promptEvent.userChoice;
      } catch (error) {
        console.warn("Brisa Play: não foi possível abrir a instalação.", error);
      }
    });
    window.addEventListener("appinstalled", () => {
      deferredPrompt = null;
      installButton.hidden = true;
    });
  }

  if (location.protocol !== "https:" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(error => {
      console.warn("Brisa Play: não foi possível ativar o modo instalável.", error);
    });
  }, { once: true });
})();
