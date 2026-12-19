"use strict";

(() => {
  const get = id => document.getElementById(id);
  const standalone = Boolean(get("party-login-window"));
  const dialog = get("party-dialog");
  const dock = get("party-dock");
  const partyButton = get("watch-party");
  const roomPanel = get("room-panel");
  const service = document.querySelector('meta[name="brisa-party"]');
  const desktop = !service;
  const loginPanel = get("party-login-panel");
  const loginButton = get("party-login");
  const officialServer = "https://brisa-play.onrender.com";
  const storedSessionKey = "brisa-play-party-session-v1";
  const serverLink = get("open-party-server");
  const codeLabel = get("pairing-code");
  const approval = get("party-approval");
  const linkParams = new URLSearchParams(location.hash.slice(1));
  const systemLogin = !desktop && linkParams.get("window") === "system";
  let pairId = !desktop && /^[0-9a-f]{32}$/u.test(linkParams.get("pair") ?? "") ? linkParams.get("pair") : "";
  let credential = null;
  let pairing = null;
  let attempt = 0;
  if (desktop) {
    try { credential = sessionCredential(JSON.parse(localStorage.getItem(storedSessionKey))); } catch {}
  }
  const auth = get("party-auth");
  const join = get("party-join");
  const acceptVideo = get("accept-video");
  const unlockVideo = get("unlock-video");
  const voiceJoin = get("voice-join");
  const mic = get("toggle-mic");
  const peers = new Map();
  let room = null;
  let joining = false;
  let microphone = null;
  let voiceOutput = null;
  let inputNode = null;
  let audioContext = null;
  let voiceEnabled = false;
  let user = null;
  let userPhoto = "";
  const firebase = service?.content === "firebase";
  const userInput = get("party-user");
  const googleButton = get("google-signin");
  let googleScript;
  if (desktop) iconLabel(get("copy-code"), "Copiar convite");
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
      library.src = "https://accounts.google.com/gsi/client?hl=pt-BR";
      library.nonce = service.nonce;
      library.onload = resolve;
      library.onerror = () => { library.remove(); googleScript = null; reject(Error("Login do Google indisponível.")); };
      document.head.append(library);
    });
    await googleScript;
    if ((!standalone && !dialog.open) || auth.hidden) return;
    googleButton.hidden = false;
    googleButton.replaceChildren();
    google.accounts.id.initialize({
      client_id: clientId, nonce, ux_mode: "popup",
      callback: async ({ credential }) => {
        try {
          const result = await api("google", { credential });
          account(result);
          message(result.created ? "Conta do Brisa Play criada com o Google." : "");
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
    const post = desktop || data;
    const url = desktop ? officialServer + "/api/desktop/" + route : "/api/" + route;
    const headers = { "Content-Type": "application/json" };
    if (desktop && credential) headers.Authorization = "Bearer " + credential.access;
    const timeout = desktop && ["pair", "session", "resume"].includes(route) ? 65_000 : 8_000;
    const response = await fetch(url, {
      method: post ? "POST" : "GET",
      ...(post ? { headers, body: JSON.stringify(data ?? {}) } : {}),
      credentials: desktop ? "omit" : "same-origin", redirect: "error", signal: AbortSignal.timeout(timeout),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error);
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function account(profile) {
    const name = profile?.username ?? null;
    user = name;
    userPhoto = profile?.photo ?? "";
    auth.hidden = desktop || !!name;
    approval.hidden = !name || !pairId;
    if (pairId) get("approve-code").textContent = pairId.slice(0, 6).toUpperCase();
    get("party-title").textContent = pairId ? (name ? "Autorizar este dispositivo" : "Entrar no Brisa Play") : "Salas do Brisa Play";
    if (standalone) {
      if (name) googleButton.hidden = true;
      return;
    }
    loginPanel.hidden = !desktop || !!name;
    join.hidden = !name || !!pairId;
    get("party-name").textContent = name ?? "";
    get("open-profile").replaceChildren(...(name ? [avatar(name, userPhoto)] : [profileIcon.cloneNode(true)]));
    iconLabel(get("open-profile"), name ? "Meu perfil" : "Entrar ou criar uma conta");
    join.querySelector('[value="create"]').textContent = currentShare() ? "Criar sala com este vídeo" : "Criar sala";
  }

  async function loadWebAccount() {
    try {
      account(await api("session"));
      if (!user) showGoogle();
    } catch { message("O servidor está indisponível. Tente novamente.", true); }
  }

  get("approve-player").addEventListener("click", async event => {
    if (!pairId || desktop) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api("approve", { id: pairId });
      if (standalone) {
        history.replaceState(null, "", "/brisa-play/login/");
        approval.hidden = true;
        get("party-title").textContent = "Dispositivo autorizado";
      }
      message("Autorização concluída. Volte para o Brisa Play.");
      if (systemLogin) location.href = "brisa-auth://complete";
    } catch (error) {
      button.disabled = false;
      message(error.message, true);
    }
  });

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
      account(signIn);
      message("");
    } catch (error) { message(error.message, true); }
  });

  get("reset-password").addEventListener("click", async () => {
    if (!firebase || !userInput.reportValidity()) return;
    try { message((await api("reset", { email: userInput.value })).notice); }
    catch (error) { message(error.message, true); }
  });

  if (standalone) {
    if (pairId) void loadWebAccount();
    else message("Abra o vídeo no Brisa Play e clique em Sala para iniciar o login.");
    return;
  }

  const rooms = document.createElement("button");
  rooms.type = "button";
  rooms.id = "open-rooms";
  rooms.title = "Criar uma sala ou entrar com um convite";
  rooms.append(partyButton.querySelector("svg").cloneNode(true), "Salas");
  get("open-profile").before(rooms);
  get("party-login-panel").querySelector("p").textContent =
    "Entre com e-mail ou Google para criar uma sala, convidar amigos e conversar durante o vídeo.";
  get("join-code").placeholder = "Cole o código do convite";
  rooms.addEventListener("click", () => {
    if (room) {
      showDock(true);
      dock.scrollIntoView({ block: "nearest" });
      get("chat-message").focus({ preventScroll: true });
    } else if (dialog.open) dialog.close();
    else void openDialog();
  });

  const largeChat = document.createElement("dialog");
  largeChat.id = "large-chat";
  largeChat.setAttribute("aria-label", "Conversa da sala");
  playerBox.append(largeChat);
  const expandChat = document.createElement("button");
  expandChat.type = "button";
  expandChat.id = "expand-chat";
  expandChat.textContent = "Ampliar chat";
  expandChat.setAttribute("aria-haspopup", "dialog");
  const chatBar = document.createElement("div");
  chatBar.className = "chat-bar";
  const participants = document.createElement("span");
  chatBar.append(participants, expandChat);
  const chatLog = get("room-chat");
  chatLog.before(chatBar);

  function resizeChat(large) {
    if (large === largeChat.open) return;
    const bottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 28;
    const offset = chatLog.scrollTop;
    expandChat.textContent = large ? "Reduzir chat" : "Ampliar chat";
    if (large) {
      largeChat.append(roomPanel);
      largeChat.showModal();
      get("chat-message").focus({ preventScroll: true });
    } else {
      largeChat.close();
      dock.prepend(roomPanel);
      expandChat.focus({ preventScroll: true });
    }
    chatLog.scrollTop = bottom ? chatLog.scrollHeight : offset;
  }
  expandChat.addEventListener("click", () => resizeChat(!largeChat.open));
  largeChat.addEventListener("cancel", event => {
    event.preventDefault();
    resizeChat(false);
  });

  function showDock(visible) {
    if (!visible) resizeChat(false);
    const reopening = dock.hidden && visible && room;
    dock.hidden = !visible;
    if (reopening) chatLog.scrollTop = chatLog.scrollHeight;
    rooms.classList.toggle("in-room", !!room);
    rooms.title = room ? "Abrir chat da sala" : "Criar uma sala ou entrar com um convite";
    partyButton.setAttribute("aria-expanded", String(visible));
    iconLabel(partyButton, room ? "Chat da sala" : "Sala");
  }

  function hideChat() {
    showDock(false);
    (session ? partyButton : rooms).focus({ preventScroll: true });
  }

  const invited = !desktop && linkParams.get("s");
  if (invited && /^[0-9a-f]{24}$/u.test(invited)) {
    get("join-code").value = invited;
    history.replaceState(null, "", "/brisa-play/");
    void openDialog();
  } else if (pairId) {
    history.replaceState(null, "", "/brisa-play/");
    void openDialog();
  }

  async function openDialog(launchLogin = false) {
    if (!dialog.open) {
      if (session) {
        dock.append(dialog);
        showDock(true);
        dialog.show();
        if (matchMedia("(max-width: 850px)").matches) dock.scrollIntoView({ block: "nearest" });
      } else {
        document.body.append(dialog);
        dialog.showModal();
      }
    }
    if (desktop) {
      await connectAccount(launchLogin);
      return;
    }
    await loadWebAccount();
  }
  partyButton.addEventListener("click", () => {
    if (room) {
      showDock(dock.hidden);
      if (!dock.hidden) dock.scrollIntoView({ block: "nearest" });
      return;
    }
    if (dialog.open) { dialog.close(); return; }
    void openDialog(true);
  });
  dialog.addEventListener("close", () => {
    if (dialog.open || room) return;
    if (!pairing?.started) resetPair();
    showDock(false);
    if (session) partyButton.focus({ preventScroll: true });
  });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape" && dialog.parentElement === dock) {
      event.preventDefault();
      dialog.close();
    }
  });
  window.addEventListener("brisa-play-stop", () => {
    if (room) showDock(true);
    else if (dialog.parentElement === dock && dialog.open) dialog.close();
  });
  get("hide-room").addEventListener("click", hideChat);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (profileDialog.open) {
      event.stopImmediatePropagation();
      event.preventDefault();
      profileDialog.close();
      return;
    }
    if (room && !dock.hidden && !document.querySelector("dialog:modal:not(#large-chat)")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (largeChat.open) resizeChat(false);
      else hideChat();
    }
  }, { capture: true });

  function resetPair() {
    ++attempt;
    pairing = null;
    serverLink.hidden = true;
    codeLabel.hidden = true;
    loginButton.hidden = false;
  }

  function sessionCredential(value) {
    if (typeof value?.access !== "string" || !/^[0-9a-f]{64}$/u.test(value.access)) return null;
    const refresh = typeof value.refresh === "string" && /^[\x21-\x7e]{20,4096}$/u.test(value.refresh) ? value.refresh : "";
    return { access: value.access, refresh };
  }

  function rememberSession(value) {
    credential = sessionCredential(value);
    try {
      if (credential) localStorage.setItem(storedSessionKey, JSON.stringify(credential));
      else localStorage.removeItem(storedSessionKey);
    } catch {}
  }

  async function connectAccount(launchLogin) {
    if (loginButton.disabled || pairing) return;
    loginButton.disabled = true;
    try {
      if (credential) {
        message("Verificando sua sessão…");
        const saved = credential;
        const state = await api("session");
        if (saved !== credential) return;
        if (state.username) {
          account(state);
          message("");
          return;
        }
        account(null);
        if (saved.refresh) {
          try {
            const restored = await api("resume", { refresh: saved.refresh });
            if (saved !== credential) return;
            if (!sessionCredential(restored) || typeof restored.username !== "string") throw Error("Não foi possível restaurar sua sessão.");
            rememberSession(restored);
            account(restored);
            message("");
            return;
          } catch (error) {
            if (saved !== credential) return;
            if (error.status !== 401) throw error;
          }
        }
        rememberSession(null);
      }
      account(null);
      if (launchLogin && dialog.open) await startLogin();
    } catch (error) {
      account(null);
      message(error.name === "TimeoutError" || error instanceof TypeError
        ? "O login está indisponível. Tente novamente." : error.message, true);
    } finally { loginButton.disabled = false; }
  }

  async function startLogin() {
    resetPair();
    const current = attempt;
    message("Preparando a janela de login…");
    const data = await api("pair", {});
    if (current !== attempt || !dialog.open) return;
    if (!/^[0-9a-f]{32}$/u.test(data.id) || !/^[0-9a-f]{64}$/u.test(data.secret)) {
      throw new Error("Não foi possível abrir o login.");
    }
    pairing = { id: data.id, secret: data.secret, end: Date.now() + 5 * 60_000 };
    serverLink.hidden = false;
    loginButton.hidden = true;
    codeLabel.hidden = false;
    codeLabel.textContent = "Código " + data.id.slice(0, 6).toUpperCase();
    message("Confirme o código na janela de login.");
    launchLoginWindow();
  }

  globalThis.brisaPartyLoginUnavailable = () => {
    if (desktop && pairing) message("Não foi possível abrir o pop-up de login. Tente abrir novamente.", true);
  };

  function launchLoginWindow() {
    if (!pairing) return;
    const launcher = globalThis.chrome?.webview ?? globalThis.webkit?.messageHandlers?.brisaPartyLogin;
    if (launcher) {
      launcher.postMessage(pairing.id);
      pollPair();
    } else globalThis.brisaPartyLoginUnavailable();
  }

  loginButton.addEventListener("click", () => void connectAccount(true));
  serverLink.addEventListener("click", launchLoginWindow);

  function pollPair() {
    const challenge = pairing;
    if (!challenge || challenge.started) return;
    challenge.started = true;
    window.setTimeout(() => claimLink(challenge), 1000);
  }

  async function claimLink(challenge) {
    if (pairing !== challenge) return;
    try {
      if (Date.now() > challenge.end) throw new Error("O código expirou. Abra o login novamente.");
      const result = await api("claim", { id: challenge.id, secret: challenge.secret, remember: true });
      if (pairing !== challenge) return;
      if (result.pending) { window.setTimeout(() => claimLink(challenge), 1800); return; }
      if (!sessionCredential(result) || typeof result.username !== "string") {
        throw new Error("O servidor não confirmou a conta.");
      }
      rememberSession(result);
      resetPair();
      account(result);
      message("Conta conectada. Crie uma sala ou entre com um código.");
    } catch (error) {
      if (challenge !== pairing) return;
      if (error instanceof TypeError || error.name === "TimeoutError") {
        window.setTimeout(() => claimLink(challenge), 2800);
        return;
      }
      resetPair();
      message(error.message, true);
    }
  }

  async function logout() {
    if (desktop) {
      void api("logout", {}).catch(() => {});
      rememberSession(null);
      resetPair();
      if (room) closeRoom();
      account(null);
      await openDialog();
      message("Você saiu da conta neste Brisa.");
      return;
    }
    try {
      await api("logout", {});
      if (room) { closeRoom(); await openDialog(); }
      account(null);
      showGoogle();
      message("");
    } catch (error) { message(error.message, true); }
  }
  const profileDialog = get("profile-dialog");
  const profileForm = get("profile-form");
  const profileIcon = get("open-profile").querySelector("svg").cloneNode(true);
  const profileName = get("profile-name");
  const profilePhoto = get("profile-photo");
  const profileStatus = get("profile-status");

  function avatar(name, photo) {
    const badge = document.createElement("span");
    badge.className = "avatar";
    badge.setAttribute("aria-hidden", "true");
    const initials = document.createElement("span");
    initials.textContent = name.trim().split(/\s+/u).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase() || "?";
    const image = document.createElement("img");
    image.alt = "";
    if (photo?.startsWith("data:image/webp;base64,")) image.src = photo;
    else setArtwork(image, photo);
    badge.append(initials, image);
    return badge;
  }

  let chosenPhoto = "";
  const photoLabel = profilePhoto.closest("label");
  photoLabel.firstChild.textContent = "Alterar foto";
  const photoHelp = document.createElement("small");
  photoHelp.textContent = "JPG, PNG ou WebP · até 8 MB";
  photoLabel.append(photoHelp);
  profileName.addEventListener("input", () => {
    profileStatus.textContent = "";
    if (!chosenPhoto) get("profile-preview").replaceChildren(avatar(profileName.value, ""));
  });
  profilePhoto.addEventListener("change", async () => {
    const file = profilePhoto.files[0];
    if (!file) return;
    const submit = profileForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8388608) throw Error();
      const bitmap = await createImageBitmap(file);
      if (profilePhoto.files[0] !== file) { bitmap.close(); return; }
      const canvas = document.createElement("canvas");
      const size = Math.min(bitmap.width, bitmap.height);
      canvas.width = canvas.height = 64;
      canvas.getContext("2d").drawImage(bitmap, (bitmap.width-size)/2, (bitmap.height-size)/2, size, size, 0, 0, 64, 64);
      bitmap.close();
      for (const quality of [.86, .65, .45, .25, .1]) {
        const url = canvas.toDataURL("image/webp", quality);
        if (url.length > 1600 || !url.startsWith("data:image/webp;")) continue;
        chosenPhoto = url;
        get("profile-preview").replaceChildren(avatar(profileName.value, url));
        profileStatus.textContent = "Salve para usar esta foto nas salas.";
        return;
      }
      throw Error();
    } catch {
      profilePhoto.value = "";
      profileStatus.textContent = "Escolha outra imagem JPG, PNG ou WebP de até 8 MB.";
    } finally { submit.disabled = false; }
  });

  function showProfile() {
    if (!user) { void openDialog(true); return; }
    profileName.value = user;
    profilePhoto.value = "";
    chosenPhoto = userPhoto;
    profileStatus.textContent = "";
    get("profile-preview").replaceChildren(avatar(user, userPhoto));
    if (!profileDialog.open) profileDialog.showModal();
  }

  get("open-profile").addEventListener("click", async () => {
    if (!user) {
      await openDialog(true);
      if (!user) return;
      dialog.close();
    }
    showProfile();
  });
  get("room-profile").addEventListener("click", showProfile);
  profileForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    profileStatus.textContent = "Salvando…";
    try {
      const updated = await api("profile", { username: profileName.value, photo: chosenPhoto });
      if (!user || !profileDialog.open) return;
      account(updated);
      profileName.value = user;
      chosenPhoto = userPhoto;
      get("profile-preview").replaceChildren(avatar(user, userPhoto));
      profileStatus.textContent = "Perfil salvo.";
    } catch (error) {
      profileStatus.textContent = error.message || "Não foi possível salvar seu perfil.";
    } finally { submit.disabled = false; }
  });
  get("party-logout").addEventListener("click", logout);
  get("room-logout").addEventListener("click", () => { profileDialog.close(); void logout(); });
  window.addEventListener("storage", event => {
    if (!desktop || event.key !== storedSessionKey) return;
    if (event.newValue === null) {
      credential = null;
      resetPair();
      if (room) closeRoom();
      account(null);
    } else if (!room) {
      try { credential = sessionCredential(JSON.parse(event.newValue)); } catch {}
    }
  });
  join.addEventListener("submit", async event => {
    event.preventDefault();
    if (!user || room || joining) return;
    const creating = event.submitter?.value === "create";
    const invite = get("join-code");
    const code = invite.value.trim();
    if (!creating && !code) { message("Informe o código do convite.", true); invite.focus(); return; }
    const playback = creating ? currentShare() : null;
    const currentVideo = session;
    const buttons = join.querySelectorAll('button[type="submit"]');
    joining = true;
    buttons.forEach(button => { button.disabled = true; });
    try {
      const result = await api(creating ? "create" : "join", {
        code, alias: get("party-alias").value,
        ...(playback && { playback }),
      });
      room = { code: result.code, peer: result.self, cursor: 0, accepted: "", revision: 0 };
      const active = room;
      if (result.playback && result.playback.source.url === session?.entry.url) room.accepted = result.playback.source.url;
      dialog.close();
      roomPanel.hidden = false;
      playerBox.classList.add("room-active");
      showDock(true);
      get("room-code").textContent = result.code.slice(0, 6).toUpperCase();
      get("room-chat").replaceChildren();
      get("chat-message").value = "";
      updateRoom(result);
      get("copy-code").focus({ preventScroll: true });
      dock.scrollIntoView({ block: "nearest" });
      if (creating && playback && !result.playback) {
        try {
          await send("playback", { action: "share", ...playback });
          if (room === active && session === currentVideo) {
            room.accepted = playback.source.url;
          }
        } catch (error) {
          if (room === active) message(error.message, true);
        }
      } else if (creating && currentVideo && !playback) {
        message("Sala criada. Abra um link HTTPS público de vídeo para compartilhar.");
      }
      if (room === active) window.setTimeout(poll, 800);
    } catch (error) { message(error.message, true); }
    finally {
      joining = false;
      buttons.forEach(button => { button.disabled = false; });
    }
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
    const members = get("room-members");
    const signature = JSON.stringify(state.members);
    if (members.dataset.state !== signature) {
      participants.textContent = state.members.length === 1 ? "1 participante" : state.members.length + " participantes";
      members.dataset.state = signature;
      members.replaceChildren(...state.members.map(member => {
        const person = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = member.peer === state.self ? member.name + " (você)" : member.name;
        person.append(avatar(member.name, member.photo), label);
        return person;
      }));
    }
    const chat = get("room-chat");
    const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 28;
    for (const item of state.messages) {
      const line = document.createElement("article");
      line.className = "chat-line";
      line.classList.toggle("chat-own", item.peer === state.self);
      const label = document.createElement("div");
      const author = document.createElement("strong");
      author.textContent = item.name;
      label.append(author);
      if (Number.isFinite(item.time)) {
        const time = document.createElement("time");
        const stamp = new Date(item.time);
        time.dateTime = stamp.toISOString();
        time.textContent = stamp.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
        label.append(time);
      }
      const text = document.createElement("p");
      text.textContent = item.message;
      label.append(text);
      line.append(avatar(item.name, item.photo), label);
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
    roomPanel.hidden = true;
    playerBox.classList.remove("room-active");
    showDock(false);
    get("room-status").textContent = "";
  }

  function releaseControls() {
    get("shared-controls").hidden = true;
    refreshSeek();
    skipBack.hidden = false;
    skipForward.hidden = false;
    stopButton.hidden = !session;
  }

  get("leave-room").addEventListener("click", () => {
    void send("leave").catch(() => {});
    closeRoom();
    (session ? partyButton : rooms).focus({ preventScroll: true });
  });
  window.addEventListener("pagehide", stopVoice);

  get("copy-code").addEventListener("click", async () => {
    if (!room) return;
    const link = new URL("/brisa-play/", desktop ? officialServer : location.origin);
    link.hash = "s=" + room.code;
    try {
      await navigator.clipboard.writeText(desktop ? room.code : link.href);
      message(desktop ? "Código da sala copiado." : "Convite copiado.");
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

  function currentShare() {
    const entry = session?.entry;
    const url = entry && makeSource(entry.url);
    if (!url || url.search || url.port || url.href.length > 2048 || url.origin === officialServer) return null;
    const host = url.hostname.replace(/\.$/u, "");
    if (!host.includes(".") || /^[\d.]+$/u.test(host) || /\.(?:invalid|test)$/iu.test(host)
        || !(entry.mode === "live" ? /\.m3u8$/iu : /\.(?:m3u8|mp4|webm)$/iu).test(url.pathname)) return null;
    return {
      source: { url: url.href, mode: entry.mode, title: entry.title },
      position: video.currentTime, paused: video.paused,
    };
  }

  get("share-video").addEventListener("click", async () => {
    const active = room;
    const playback = currentShare();
    if (!active || !playback) { message("Abra um vídeo HTTPS público, sem parâmetros de acesso, para compartilhar.", true); return; }
    try {
      await send("playback", { action: "share", ...playback });
      if (room !== active) return;
      if (session?.entry.url === playback.source.url) active.accepted = playback.source.url;
      message("Vídeo compartilhado.");
    } catch (error) { if (room === active) message(error.message, true); }
  });

  window.addEventListener("brisa-play-local-source", event => {
    if (!room?.accepted || event.detail === room.accepted) return;
    room.accepted = "";
    releaseControls();
  });

  acceptVideo.addEventListener("click", () => {
    const current = room?.state?.playback;
    if (!current) return;
    room.accepted = current.source.url;
    applyPlayback();
    if (!current.paused) void video.play().catch(() => { unlockVideo.hidden = false; });
    hideChat();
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
    stopButton.hidden = true;
    get("shared-controls").hidden = false;
    refreshSeek();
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
    iconLabel(mic, "Ligar microfone", "micoff");
    inputNode?.disconnect();
    inputNode = null;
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
    voiceOutput?.stream.getTracks().forEach(track => track.stop());
    voiceOutput = null;
    if (audioContext) void audioContext.close().catch(() => {});
    audioContext = null;
    voiceJoin.setAttribute("aria-pressed", "false");
    iconLabel(voiceJoin, "Ouvir sala");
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
        voiceOutput = audioContext.createMediaStreamDestination();
        await audioContext.resume();
      }
      if (room !== active) return;
      await send("voice", { enabled: enable });
      if (room !== active || !enable) return;
      voiceEnabled = true;
      voiceJoin.setAttribute("aria-pressed", "true");
      iconLabel(voiceJoin, "Sair do áudio");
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
      inputNode = audioContext.createMediaStreamSource(stream);
      inputNode.connect(voiceOutput);
      mic.setAttribute("aria-pressed", "true");
      iconLabel(mic, "Desligar microfone", "mic");
    } catch {
      stopMicrophone();
      message("Microfone indisponível. Confira a permissão no navegador e no sistema.", true);
    } finally { mic.disabled = false; }
  });

  function makePeer(id, iceServers) {
    const connection = new RTCPeerConnection({ iceServers });
    const audio = document.createElement("audio");
    audio.autoplay = true;
    get("voice-audio").append(audio);
    connection.ontrack = event => {
      audio.srcObject = new MediaStream([event.track]);
      const play = () => { void audio.play().catch(() => { audio.controls = true; }); };
      event.track.addEventListener("unmute", play);
      play();
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed") {
        const relay = iceServers.some(server => [server.urls].flat().some(url => /^turns?:/iu.test(url)));
        message(relay ? "O áudio perdeu a conexão. Desative e reative a escuta para reconectar."
          : "A rede impediu a conexão de voz. Esta sala precisa de um relay TURN.", true);
      } else if (connection.connectionState === "connected" && get("room-status").dataset.error === "true"
          && [...peers.values()].every(item => item.connection.connectionState !== "failed")) {
        message("");
      }
    };
    const peer = { connection, audio };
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
      const stream = voiceOutput.stream;
      peer.connection.addTrack(stream.getAudioTracks()[0], stream);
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
        if (peers.get(item.from) !== peer || !voiceEnabled) continue;
        const stream = voiceOutput.stream;
        peer.connection.addTrack(stream.getAudioTracks()[0], stream);
        void peer.connection.createAnswer().then(answer => signal(item.from, peer, answer))
          .catch(() => message("Não foi possível responder à conexão de voz.", true));
      } else if (item.type === "answer" && state.self < item.from) {
        await peers.get(item.from)?.connection.setRemoteDescription(item);
      }
    }
  }
})();
