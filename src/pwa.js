"use strict";

(() => {
  if (location.protocol !== "https:" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(error => {
      console.warn("Brisa Play: não foi possível ativar o modo instalável.", error);
    });
  }, { once: true });
})();
