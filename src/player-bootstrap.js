"use strict";

// Load avbridge before the Brisa player so its HTMLMediaElement-compatible
// custom element can replace the native <video>. If the CDN is unavailable,
// retain the original native element and continue with the existing player.
(async () => {
  const video = document.getElementById("video");
  try {
    globalThis.AVBRIDGE_LIBAV_BASE =
      "https://cdn.jsdelivr.net/npm/avbridge@2.14.0/vendor/libav";
    const library = import(
      "https://cdn.jsdelivr.net/npm/avbridge@2.14.0/dist/element-browser.min.js"
    );
    await Promise.race([
      library,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 7000))
    ]);
    if (video && customElements.get("avbridge-video")) {
      const enhanced = document.createElement("avbridge-video");
      for (const attribute of video.attributes) {
        enhanced.setAttribute(attribute.name, attribute.value);
      }
      enhanced.style.cssText = video.style.cssText;
      // Preserve the native media APIs used by Brisa's existing controls.
      Object.defineProperties(enhanced, {
        load: { value: () => enhanced.videoElement.load() },
        textTracks: { get: () => enhanced.videoElement.textTracks },
        error: { get: () => enhanced.videoElement.error },
        audioTracks: { get: () => enhanced.videoElement.audioTracks },
        requestPictureInPicture: {
          value: () => enhanced.videoElement.requestPictureInPicture()
        }
      });
      video.replaceWith(enhanced);
    }
  } catch (error) {
    console.warn("[Brisa] avbridge indisponível; usando reprodução nativa.", error);
  }

  for (const src of ["/hls.js", "/player-logos.js", "/player.js", "/party.js", "/pwa.js"]) {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Falha ao carregar " + src));
      document.head.appendChild(script);
    }).catch(error => console.error("[Brisa] " + error.message));
  }
})();
