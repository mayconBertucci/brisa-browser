"use strict";

(() => {
  const installButton = document.querySelector("#install-app");
  const isIOS = /iphone|ipad|ipod/iu.test(navigator.userAgent)
    || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const isInstalled = window.matchMedia("(display-mode: standalone)").matches
    || navigator.standalone === true;
  let deferredPrompt = null;

  if (installButton) {
    installButton.hidden = isInstalled;
    installButton.textContent = isIOS ? "Adicionar à tela inicial" : "Instalar app";

    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      deferredPrompt = event;
      installButton.hidden = false;
      installButton.textContent = "Instalar app";
    });

    installButton.addEventListener("click", async () => {
      if (deferredPrompt) {
        const promptEvent = deferredPrompt;
        deferredPrompt = null;
        try {
          await promptEvent.prompt();
          const choice = await promptEvent.userChoice;
          if (choice?.outcome === "accepted") installButton.hidden = true;
        } catch (error) {
          console.warn("Brisa Play: não foi possível abrir a instalação.", error);
        }
        return;
      }

      if (isIOS) {
        window.alert("Para instalar o Brisa Play no iPhone ou iPad:\n\n1. Abra esta página no Safari.\n2. Toque em Compartilhar.\n3. Escolha “Adicionar à Tela de Início”.\n4. Confirme em Adicionar.");
      } else {
        window.alert("Para instalar o Brisa Play:\n\nAbra o menu do navegador e escolha “Instalar app”, “Instalar Brisa Play” ou “Adicionar à tela inicial”. Se a opção não aparecer, atualize a página e tente novamente pelo Chrome ou Edge.");
      }
    });

    window.addEventListener("appinstalled", () => {
      deferredPrompt = null;
      installButton.hidden = true;
    });
  }

  if (location.protocol !== "https:" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", {
      scope: "/brisa-play/",
      updateViaCache: "none"
    }).catch(error => {
      console.warn("Brisa Play: não foi possível ativar o modo instalável.", error);
    });
  }, { once: true });
})();
