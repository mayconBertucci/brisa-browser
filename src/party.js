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


(() => {
  if (!document.querySelector('meta[name="brisa-party"]')) return;

  const dialog = get("party-dialog");
  const auth = get("party-auth");
  const join = get("party-join");
  const acceptVideo = get("accept-video");
  const unlockVideo = get("unlock-video");
  const voiceJoin = get("voice-join");
  const mic = get("toggle-mic");
  const peers = new Map();
  let room = null;
  let microphone = null;
  let silence = null;
  let audioContext = null;
  let voiceEnabled = false;
  let user = null;
  const firebase = document.querySelector('meta[name="brisa-party"]').content === "firebase";
  const userInput = get("party-user");
  const googleButton = get("google-signin");
  let googleScript;
  if (firebase) {
    userInput.type = "email";
    userInput.maxLength = 254;
    userInput.autocomplete = "email";
    userInput.removeAttribute("pattern");
    userInput.minLength = 0;
    get("party-user-label").textContent = "E-mail";
    get("party-password-help").textContent = "Use uma senha de pelo menos 12 caracteres. O endereço precisa ser confirmado antes do primeiro acesso.";
    get("reset-password").hidden = false;
  }

  async function renderGoogle() {
    const { clientId, nonce } = await api("google");
    googleScript ??= new Promise((resolve, reject) => {
      const library = document.createElement("script");
      library.src = "https://accounts.google.com/gsi/client";
      library.onload = resolve;
      library.onerror = () => { library.remove(); googleScript = null; reject(Error("Login do Google indisponível.")); };
      document.head.append(library);
    });
    await googleScript;
    if (!dialog.open || auth.hidden) return;
    googleButton.hidden = false;
    googleButton.replaceChildren();
    google.accounts.id.initialize({
      client_id: clientId, nonce, ux_mode: "popup",
      callback: async ({ credential }) => {
        try {
          account((await api("google", { credential })).username);
          message("");
        } catch (error) {
          message(error.message, true);
          void renderGoogle().catch(() => {});
        }
      },
    });
    google.accounts.id.renderButton(googleButton, { theme: "outline", size: "large", locale: "pt-BR" });
  }

  function showGoogle() {
    if (firebase) void renderGoogle().catch(() => { googleButton.hidden = true; });
  }

  function message(text, error = false) {
    const field = room ? get("room-status") : get("party-status");
    field.textContent = text;
    field.dataset.error = String(error);
  }

  async function api(route, data) {
    const response = await fetch("/api/" + route, {
      method: data ? "POST" : "GET",
      ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}),
      credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(6000),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error);
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function account(name) {
    user = name;
    auth.hidden = !!name;
    join.hidden = !name;
    get("party-name").textContent = name ?? "";
  }

  const invited = new URLSearchParams(location.hash.slice(1)).get("s");
  if (invited && /^[0-9a-f]{24}$/u.test(invited)) {
    get("join-code").value = invited;
    history.replaceState(null, "", "/brisa-play/");
    void openDialog();
  }

  async function openDialog() {
    if (!dialog.open) dialog.showModal();
    try {
      account((await api("session")).username);
      if (!user) showGoogle();
    }
    catch { message("O servidor está indisponível. Tente novamente.", true); }
  }
  get("open-party").addEventListener("click", openDialog);

  auth.addEventListener("submit", async event => {
    event.preventDefault();
    const password = get("party-password");
    const result = api(event.submitter?.value === "register" ? "register" : "login", {
      [firebase ? "email" : "username"]: userInput.value, password: password.value,
    });
    password.value = "";
    try {
      const signIn = await result;
      if (signIn.notice) { message(signIn.notice); return; }
      account(signIn.username);
      message("");
    } catch (error) { message(error.message, true); }
  });
  get("party-logout").addEventListener("click", async () => {
    try {
      await api("logout", {});
      account(null);
      showGoogle();
      message("");
    } catch (error) { message(error.message, true); }
  });
  get("reset-password").addEventListener("click", async () => {
    if (!firebase || !userInput.reportValidity()) return;
    try { message((await api("reset", { email: userInput.value })).notice); }
    catch (error) { message(error.message, true); }
  });
  join.addEventListener("submit", async event => {
    event.preventDefault();
    if (!user || room) return;
    try {
      const creating = event.submitter?.value === "create";
      const result = await api(creating ? "create" : "join", { code: get("join-code").value, alias: get("party-alias").value });
      room = { code: result.code, peer: result.self, cursor: 0, accepted: "", revision: 0 };
      dialog.close();
      get("room-panel").hidden = false;
      get("room-code").textContent = result.code.slice(0, 6);
      get("room-chat").replaceChildren();
      updateRoom(result);
      get("room-panel").scrollIntoView({ block: "nearest" });
      window.setTimeout(poll, 800);
    } catch (error) { message(error.message, true); }
  });

  function send(action, data = {}) {
    if (!room) return Promise.reject(new Error("Entre na sala para continuar."));
    return api("r/" + room.code + "/" + action, data);
  }

  async function poll() {
    const active = room;
    if (!active) return;
    try {
      const state = await send("state", { after: active.cursor });
      if (active !== room) return;
      if (active.disconnected) message("");
      active.disconnected = false;
      updateRoom(state);
    } catch (error) {
      if (active !== room) return;
      if ([401, 404].includes(error.status)) {
        closeRoom();
        void openDialog();
        message(error.message, true);
        return;
      }
      active.disconnected = true;
      message("Reconectando à sala…", true);
    }
    if (room === active) window.setTimeout(poll, active.disconnected ? 1800 : 800);
  }

  function updateRoom(state) {
    if (!room) return;
    room.cursor = state.cursor;
    room.state = state;
    room.received = performance.now();
    get("room-members").textContent = state.members.map(member => member.name).join(" · ");
    const chat = get("room-chat");
    const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 28;
    for (const item of state.messages) {
      const line = document.createElement("p");
      const author = document.createElement("strong");
      author.textContent = item.name;
      line.append(author, document.createTextNode(item.message));
      chat.append(line);
    }
    while (chat.childElementCount > 60) chat.firstElementChild.remove();
    if (atBottom) chat.scrollTop = chat.scrollHeight;
    applyPlayback();
    if (voiceEnabled) void updateVoice(state).catch(() => message("A voz perdeu a conexão. Ative Ouvir sala novamente.", true));
  }

  function closeRoom() {
    room = null;
    stopVoice();
    releaseControls();
    acceptVideo.hidden = true;
    get("room-panel").hidden = true;
    get("room-status").textContent = "";
  }

  function releaseControls() {
    video.controls = true;
    get("shared-controls").hidden = true;
    stopButton.hidden = !session;
  }

  get("leave-room").addEventListener("click", () => {
    void send("leave").catch(() => {});
    closeRoom();
    get("open-party").focus();
  });
  window.addEventListener("pagehide", stopVoice);

  get("copy-code").addEventListener("click", async () => {
    if (!room) return;
    const link = new URL("/brisa-play/", location.origin);
    link.hash = "s=" + room.code;
    try {
      await navigator.clipboard.writeText(link.href);
      message("Convite copiado.");
    } catch {
      message("Código da sala " + room.code);
    }
  });

  get("chat-form").addEventListener("submit", async event => {
    event.preventDefault();
    const input = get("chat-message");
    const text = input.value.trim();
    if (!text) return;
    try {
      await send("chat", { message: text });
      if (input.value.trim() === text) input.value = "";
    } catch (error) { message(error.message, true); }
  });

  get("share-video").addEventListener("click", async () => {
    if (!room || !session) { message("Abra um vídeo ou canal antes de compartilhar.", true); return; }
    const { entry } = session;
    if (entry.local) { message("Escolha um link público de vídeo para compartilhar com a sala.", true); return; }
    try {
      await send("playback", { action: "share", source: entry });
      if (room) room.accepted = entry.url;
      message("Vídeo compartilhado.");
    } catch (error) { message(error.message, true); }
  });

  acceptVideo.addEventListener("click", () => {
    const current = room?.state?.playback;
    if (!current) return;
    room.accepted = current.source.url;
    applyPlayback();
    if (!current.paused) void video.play().catch(() => { unlockVideo.hidden = false; });
    get("screen").scrollIntoView({ block: "nearest" });
  });

  function applyPlayback() {
    const playback = room?.state?.playback;
    if (!playback) return;
    const { source } = playback;
    const accepted = room.accepted === source.url;
    acceptVideo.hidden = accepted;
    acceptVideo.textContent = "Abrir " + source.title;
    if (!accepted) {
      if (session?.fromRoom) stop();
      releaseControls();
      return;
    }
    const url = makeSource(source.url);
    if (!url) return;
    if (session?.entry.url !== url.href) {
      const entry = remoteEntry(url, source.mode, source.title);
      start(entry, 0, 0, false, true);
    }
    video.controls = false;
    stopButton.hidden = true;
    get("shared-controls").hidden = false;
    get("room-back").hidden = source.mode === "live";
    get("room-forward").hidden = source.mode === "live";
    if (video.readyState < 1) return;
    const elapsed = (room.state.now - playback.updated + performance.now() - room.received) / 1000;
    const target = Math.min(video.duration || Infinity, playback.position + (playback.paused ? 0 : elapsed));
    const threshold = room.revision === playback.revision ? 2 : .45;
    room.revision = playback.revision;
    if (source.mode === "vod" && Math.abs(video.currentTime - target) > threshold) video.currentTime = target;
    if (playback.paused) {
      video.pause();
      unlockVideo.hidden = true;
    } else if (video.paused && !video.ended && unlockVideo.hidden) {
      void video.play().catch(error => {
        if (error.name === "NotAllowedError" && room) unlockVideo.hidden = false;
      });
    }
  }

  video.addEventListener("loadedmetadata", applyPlayback);
  unlockVideo.addEventListener("click", async () => {
    try { await video.play(); unlockVideo.hidden = true; }
    catch { message("Não foi possível iniciar o vídeo neste aparelho.", true); }
  });
  get("room-mute").addEventListener("click", event => {
    video.muted = !video.muted;
    event.currentTarget.setAttribute("aria-pressed", String(video.muted));
    event.currentTarget.textContent = video.muted ? "Ativar som do vídeo" : "Silenciar vídeo";
  });

  for (const [id, action, delta] of [
    ["room-play", "play"], ["room-pause", "pause"], ["room-back", "seek", -10], ["room-forward", "seek", 10],
  ]) {
    get(id).addEventListener("click", async () => {
      const source = room?.state?.playback?.source.url;
      if (!source || room.accepted !== source) return;
      if (action === "play") void video.play().catch(() => {});
      else if (action === "pause") video.pause();
      try { await send("playback", { action, source, delta }); }
      catch (error) { message(error.message, true); }
    });
  }

  function stopMicrophone() {
    microphone?.getTracks().forEach(track => track.stop());
    microphone = null;
    mic.setAttribute("aria-pressed", "false");
    mic.textContent = "Ligar microfone";
    for (const { sender } of peers.values()) void sender.replaceTrack(silence?.getAudioTracks()[0] ?? null).catch(() => {});
  }

  function removePeer(id, peer) {
    peers.delete(id);
    peer.connection.close();
    peer.audio.remove();
  }
  function stopVoice() {
    voiceEnabled = false;
    stopMicrophone();
    for (const [id, peer] of peers) removePeer(id, peer);
    silence?.getTracks().forEach(track => track.stop());
    silence = null;
    if (audioContext) void audioContext.close().catch(() => {});
    audioContext = null;
    voiceJoin.setAttribute("aria-pressed", "false");
    voiceJoin.textContent = "Ouvir sala";
    mic.hidden = true;
  }

  voiceJoin.addEventListener("click", async () => {
    if (!room || !globalThis.RTCPeerConnection || !globalThis.AudioContext || !isSecureContext) {
      message("A voz precisa de um navegador compatível e uma conexão segura.", true);
      return;
    }
    const active = room;
    const enable = !voiceEnabled;
    voiceJoin.disabled = true;
    if (!enable) stopVoice();
    try {
      if (enable) {
        audioContext = new AudioContext();
        silence = audioContext.createMediaStreamDestination().stream;
        await audioContext.resume();
      }
      if (room !== active) return;
      await send("voice", { enabled: enable });
      if (room !== active || !enable) return;
      voiceEnabled = true;
      voiceJoin.setAttribute("aria-pressed", "true");
      voiceJoin.textContent = "Sair do áudio";
      mic.hidden = false;
      message("Áudio da sala ligado. A conexão direta pode compartilhar seu endereço de rede com quem entrou no áudio.");
    } catch (error) {
      stopVoice();
      message(error.message, true);
    } finally { voiceJoin.disabled = false; }
  });
  mic.addEventListener("click", async () => {
    if (!room || !voiceEnabled) return;
    if (microphone) { stopMicrophone(); return; }
    const active = room;
    mic.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (room !== active || !voiceEnabled) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      microphone = stream;
      const [track] = stream.getAudioTracks();
      track.addEventListener("ended", stopMicrophone, { once: true });
      for (const { sender } of peers.values()) await sender.replaceTrack(track);
      mic.setAttribute("aria-pressed", "true");
      mic.textContent = "Desligar microfone";
    } catch {
      stopMicrophone();
      message("Microfone indisponível. Confira a permissão no navegador e no sistema.", true);
    } finally { mic.disabled = false; }
  });

  function makePeer(id, iceServers) {
    const connection = new RTCPeerConnection({ iceServers });
    const stream = microphone ?? silence;
    const { sender } = connection.addTransceiver(stream.getAudioTracks()[0], { direction: "sendrecv", streams: [stream] });
    const audio = document.createElement("audio");
    audio.autoplay = true;
    get("voice-audio").append(audio);
    connection.ontrack = event => {
      audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      void audio.play().catch(() => { audio.controls = true; });
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed") {
        message("Uma conexão de voz falhou. Confira se o servidor tem um relay TURN.", true);
      }
    };
    const peer = { connection, sender, audio };
    peers.set(id, peer);
    return peer;
  }

  async function signal(id, peer, description) {
    await peer.connection.setLocalDescription(description);
    await new Promise(resolve => {
      if (peer.connection.iceGatheringState === "complete") { resolve(); return; }
      function done() {
        clearTimeout(timeout);
        peer.connection.removeEventListener("icegatheringstatechange", change);
        resolve();
      }
      function change() { if (peer.connection.iceGatheringState === "complete") done(); }
      const timeout = setTimeout(done, 4200);
      peer.connection.addEventListener("icegatheringstatechange", change);
    });
    if (peers.get(id) !== peer || !voiceEnabled) return;
    const { type, sdp } = peer.connection.localDescription;
    await send("signal", { to: id, type, sdp });
  }

  async function updateVoice(state) {
    const active = [...state.members].filter(item => item.voice && item.peer !== state.self);
    const available = new Set(active.map(item => item.peer));
    for (const [id, peer] of peers) if (!available.has(id)) removePeer(id, peer);
    for (const { peer: id } of active) {
      if (state.self > id || peers.has(id)) continue;
      const peer = makePeer(id, state.ice);
      void peer.connection.createOffer().then(description => signal(id, peer, description))
        .catch(() => message("Não foi possível iniciar uma conexão de voz.", true));
    }
    for (const item of state.signals) {
      if (!available.has(item.from) || !voiceEnabled || state.code !== room?.code) continue;
      if (item.type === "offer" && state.self > item.from) {
        const previous = peers.get(item.from);
        if (previous) removePeer(item.from, previous);
        const peer = makePeer(item.from, state.ice);
        await peer.connection.setRemoteDescription(item);
        void peer.connection.createAnswer().then(answer => signal(item.from, peer, answer))
          .catch(() => message("Não foi possível responder à conexão de voz.", true));
      } else if (item.type === "answer" && state.self < item.from) {
        await peers.get(item.from)?.connection.setRemoteDescription(item);
      }
    }
  }
})();
