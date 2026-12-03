"use strict";

(() => {
  const dialog = get("party-dialog");
  const remoteAccess = get("party-server");
  const serverLink = get("open-party-server");

  if (!document.querySelector('meta[name="brisa-party"]')) {
    get("open-party").addEventListener("click", () => {
      remoteAccess.hidden = false;
      dialog.showModal();
    });
    remoteAccess.addEventListener("submit", event => {
      event.preventDefault();
      const url = makeSource(get("party-url").value.trim());
      serverLink.hidden = true;
      if (!url || url.search) {
        get("party-status").textContent = "Informe o endereço HTTPS do servidor de salas.";
        return;
      }
      serverLink.href = new URL("/brisa-play/", url).href;
      serverLink.hidden = false;
      get("party-status").textContent = "";
      serverLink.focus();
    });
    get("party-url").addEventListener("input", () => { serverLink.hidden = true; });
  }
})();
