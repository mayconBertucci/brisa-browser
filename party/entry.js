"use strict";

(() => {
  const pairing = new URLSearchParams(location.hash.slice(1));
  const code = pairing.get("pair");
  if (!/^[0-9a-f]{32}$/u.test(code ?? "")) return;
  const fragment = new URLSearchParams({ pair: code });
  if (pairing.get("window") === "system") fragment.set("window", "system");
  document.documentElement.hidden = true;
  location.replace("/brisa-play/login/#" + fragment);
})();
