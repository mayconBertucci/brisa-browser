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
  const shareVideo = get("share-video");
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
  let serverProfile = null;
  let friendProfileSyncAccount = "";
  let friendProfileSyncPromise = null;
  let localProfile = {};
  // Initialize account-library sync state before account() can run during login.
  let syncAttempt = 0;
  let lastSyncStatus = "";
  let lastAutoSyncAccount = "";
  let lastAutoSyncAt = 0;
  let autoSyncTimer = null;
  let syncRunning = false;
  let syncPending = false;
  let syncAuthBlocked = false;
  const profilePrefix = "brisa-play-profile-v1:";
  const firebase = service?.content === "firebase";
  const userInput = get("party-user");
  const googleButton = get("google-signin");
  let googleScript;
  if (desktop) iconLabel(get("copy-code"), "Copiar convite");
  auth.classList.add("google-only");
  auth.querySelectorAll("label, button[type=submit], #reset-password, small").forEach(element => { element.hidden = true; });
  userInput.required = false;
  get("party-password").required = false;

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
    const timeout = route === "library" ? 35000 : desktop && ["pair", "session", "resume"].includes(route) ? 65_000 : 8_000;
    const response = await fetch(url, {
      method: post ? "POST" : "GET",
      ...(post ? { headers, body: JSON.stringify(data ?? {}) } : {}),
      credentials: desktop ? "omit" : "same-origin", redirect: "error", signal: AbortSignal.timeout(timeout),
    });
    const result = await response.json().catch(error => {
      if (response.ok) throw error;
      return {};
    });
    if (!response.ok) {
      const error = new Error(result.error || "O servidor não conseguiu concluir a solicitação.");
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function account(profile) {
    const previousAccountId = serverProfile?.accountId;
    serverProfile = profile?.username ? {
      username: profile.username, photo: profile.photo || "",
      accountId: profile.accountId, email: profile.email,
    } : null;
    document.body.classList.toggle("brisa-authenticated", !!serverProfile);
    localProfile = {};
    for (const key of profileKeys()) {
      try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (!saved) continue;
        if (typeof saved.username === "string" && saved.username.trim() && saved.username.length <= 48) localProfile.username = saved.username;
        if (typeof saved.photo === "string" && saved.photo.length <= 1600 && /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/u.test(saved.photo)) localProfile.photo = saved.photo;
        break;
      } catch {}
    }
    if (previousAccountId !== serverProfile?.accountId) {
      friendProfileSyncAccount = "";
      syncAttempt++;
      lastAutoSyncAccount = "";
      syncPending = false;
      syncAuthBlocked = false;
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    if (window.brisaSetAccountScope?.(serverProfile?.accountId)) {
      // A failed localStorage write must not trap the desktop app in a reload loop.
      const reloadKey = "brisa-play-account-scope-reloaded:" + (serverProfile?.accountId || "anonymous");
      let alreadyReloaded = false;
      try {
        alreadyReloaded = sessionStorage.getItem(reloadKey) === "1";
        if (!alreadyReloaded) sessionStorage.setItem(reloadKey, "1");
      } catch { alreadyReloaded = true; }
      if (!alreadyReloaded) {
        location.reload();
        return;
      }
    }
    const name = localProfile.username ?? serverProfile?.username ?? null;
    user = name;
    userPhoto = localProfile.photo ?? serverProfile?.photo ?? "";
    auth.hidden = desktop || !!name;
    approval.hidden = !name || !pairId;
    if (pairId) get("approve-code").textContent = pairId.slice(0, 6).toUpperCase();
    get("party-title").textContent = pairId ? (name ? "Autorizar este dispositivo" : "Entrar no Brisa Play") : "Salas do Brisa Play";
    void registerFriendProfile();
    if (standalone) {
      if (name) googleButton.hidden = true;
      return;
    }
    if (!name && profileDialog.open) profileDialog.close();
    loginPanel.hidden = !desktop || !!name;
    join.hidden = !name || !!pairId;
    resetFriends();
    get("party-name").textContent = name ?? "";
    const headerName = document.createElement("span");
    headerName.className = "profile-header-name";
    headerName.textContent = name ?? "";
    get("open-profile").replaceChildren(...(name ? [avatar(name, userPhoto), headerName] : [profileIcon.cloneNode(true)]));
    iconLabel(get("open-profile"), name ? "Meu perfil · " + name : "Entrar ou criar uma conta");
    join.querySelector('[value="create"]').textContent = currentShare() ? "Criar sala com este vídeo" : "Criar sala";
    if (serverProfile?.accountId && /^[a-f0-9]{64}$/u.test(serverProfile.accountId)
        && (lastAutoSyncAccount !== serverProfile.accountId || Date.now() - lastAutoSyncAt >= 60_000))
      scheduleAutoSync(lastAutoSyncAccount !== serverProfile.accountId);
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
    "Entre com sua conta Google para acessar o Brisa Play, criar salas e conversar com amigos.";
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
  const chatModes = document.createElement("div");
  chatModes.className = "chat-modes";
  const overlayMode = document.createElement("button");
  overlayMode.type = "button";
  overlayMode.textContent = "Sobre o vídeo";
  overlayMode.setAttribute("aria-label", "Mostrar mensagens sobre o vídeo");
  const sidebarMode = document.createElement("button");
  sidebarMode.type = "button";
  sidebarMode.textContent = "Lateral";
  sidebarMode.setAttribute("aria-label", "Mostrar conversa lateral");
  chatModes.append(overlayMode, sidebarMode);
  chatBar.append(participants, chatModes, expandChat);
  const chatLog = get("room-chat");
  const overlayLog = document.createElement("div");
  overlayLog.id = "room-chat-overlay";
  overlayLog.className = "room-chat-overlay";
  overlayLog.setAttribute("aria-hidden", "true");
  get("video").parentElement.append(overlayLog);
  let chatMode = "overlay";
  let previousChatMode = "overlay";
  const recentChatItems = [];
  const overlayEntries = new Set();

  function removeOverlayEntry(entry) {
    for (const timer of entry.timers) clearTimeout(timer);
    overlayEntries.delete(entry);
    entry.element.remove();
  }

  function clearOverlay() {
    for (const entry of [...overlayEntries]) removeOverlayEntry(entry);
  }

  function showOverlayMessage(item, self, lifetime = 8200) {
    if (chatMode !== "overlay" || lifetime <= 0) return;
    const element = createChatLine(item, self, false);
    overlayLog.append(element);
    const entry = { element, timers: [] };
    overlayEntries.add(entry);
    while (overlayEntries.size > 4) removeOverlayEntry(overlayEntries.values().next().value);
    const fadeAfter = Math.max(0, lifetime - 1400);
    entry.timers.push(window.setTimeout(() => element.classList.add("chat-fade"), fadeAfter));
    entry.timers.push(window.setTimeout(() => removeOverlayEntry(entry), lifetime));
  }

  function setChatMode(mode) {
    const next = mode === "sidebar" ? "sidebar" : "overlay";
    chatMode = next;
    document.body.dataset.chatMode = next;
    overlayMode.setAttribute("aria-pressed", String(next === "overlay"));
    sidebarMode.setAttribute("aria-pressed", String(next === "sidebar"));
    overlayLog.hidden = next !== "overlay";
    clearOverlay();
    if (next === "overlay") {
      const now = Date.now();
      const recent = recentChatItems
        .filter(item => Number.isFinite(item.time) && now - item.time < 8200)
        .slice(-4);
      for (const item of recent) showOverlayMessage(item, room?.state?.self, 8200 - (now - item.time));
    }
  }
  overlayMode.addEventListener("click", () => setChatMode("overlay"));
  sidebarMode.addEventListener("click", () => setChatMode("sidebar"));
  setChatMode("overlay");
  chatLog.before(chatBar);
  const unread = document.createElement("button");
  unread.type = "button";
  unread.id = "chat-unread";
  unread.hidden = true;
  unread.onclick = () => { chatLog.scrollTop = chatLog.scrollHeight; unread.hidden = true; };
  chatLog.addEventListener("scroll", () => {
    if (chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 28) unread.hidden = true;
  }, {passive:true});
  let replyId = null;
  const replyBar = document.createElement("div");
  replyBar.id = "chat-reply";
  replyBar.hidden = true;
  const quote = document.createElement("span");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.setAttribute("aria-label","Cancelar resposta");
  cancel.textContent = "×";
  function resetReply() { replyId = null; replyBar.hidden = true; quote.textContent = ""; }
  cancel.onclick = resetReply;
  replyBar.append(quote, cancel);
  chatLog.after(unread,replyBar);

  function createChatLine(item, self, replyable = true, previous = null) {
    const line = document.createElement("article");
    line.className = "chat-line";
    line.classList.toggle("chat-own", item.peer === self);
    const previousTime = Number(previous?.dataset.time);
    const sameAuthor = previous?.dataset.peer === String(item.peer ?? "");
    const closeInTime = Number.isFinite(item.time) && Number.isFinite(previousTime)
      && item.time >= previousTime && item.time - previousTime <= 120_000;
    if (sameAuthor && closeInTime) line.classList.add("chat-continuation");
    line.dataset.peer = String(item.peer ?? "");
    line.dataset.time = String(item.time ?? 0);

    const label = document.createElement("div");
    const meta = document.createElement("div");
    meta.className = "chat-meta";
    const author = document.createElement("strong");
    author.textContent = item.name;
    meta.append(author);
    if (Number.isFinite(item.time)) {
      const time = document.createElement("time");
      const stamp = new Date(item.time);
      time.dateTime = stamp.toISOString();
      time.textContent = stamp.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      meta.append(time);
    }
    label.append(meta);
    if (item.reply) {
      const context = document.createElement("blockquote");
      context.textContent = item.reply.name + " · " + item.reply.message;
      label.append(context);
    }
    const text = document.createElement("p");
    text.textContent = item.message;
    label.append(text);
    if (replyable) {
      const reply = document.createElement("button");
      reply.type = "button";
      reply.className = "chat-answer";
      reply.textContent = "↩";
      reply.setAttribute("aria-label", "Responder a " + item.name);
      reply.title = "Responder";
      reply.onclick = () => {
        replyId = item.id;
        quote.textContent = item.name + " · " + item.message;
        replyBar.hidden = false;
        get("chat-message").focus();
      };
      label.append(reply);
    }
    line.append(avatar(item.name, item.photo), label);
    return line;
  }

  function resizeChat(large) {
    if (large === largeChat.open) return;
    const bottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 28;
    const offset = chatLog.scrollTop;
    expandChat.textContent = large ? "Reduzir chat" : "Ampliar chat";
    if (large) {
      previousChatMode = document.body.dataset.chatMode || "overlay";
      setChatMode("sidebar");
      largeChat.append(roomPanel);
      largeChat.showModal();
      get("chat-message").focus({ preventScroll: true });
    } else {
      largeChat.close();
      dock.prepend(roomPanel);
      setChatMode(previousChatMode);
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

  function profileKeys() {
    if (!serverProfile) return [];
    const keys = [];
    if (/^[0-9a-f]{64}$/u.test(serverProfile.accountId)) keys.push(profilePrefix + serverProfile.accountId);
    if (desktop && credential?.profileScope) keys.push(profilePrefix + credential.profileScope);
    return keys;
  }

  function sessionCredential(value) {
    if (typeof value?.access !== "string" || !/^[0-9a-f]{64}$/u.test(value.access)) return null;
    const refresh = typeof value.refresh === "string" && /^[\x21-\x7e]{20,4096}$/u.test(value.refresh) ? value.refresh : "";
    const profileScope = /^[0-9a-f-]{36}$/u.test(value.profileScope) ? value.profileScope : "";
    return { access: value.access, refresh, profileScope };
  }

  function rememberSession(value) {
    credential = sessionCredential(value);
    try {
      if (credential) {
        credential.profileScope ||= crypto.randomUUID();
        localStorage.setItem(storedSessionKey, JSON.stringify(credential));
      }
      else localStorage.removeItem(storedSessionKey);
    } catch {}
  }

  async function connectAccount(launchLogin) {
    if (loginButton.disabled || pairing) return;
    loginButton.disabled = true;
    try {
      if (credential) {
        if (!credential.profileScope) rememberSession(credential);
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
            rememberSession({ ...restored, profileScope: saved.profileScope });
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
      if (room) closeRoom();
      account(null);
      showGoogle();
      await openDialog(true);
      message("");
    } catch (error) { message(error.message, true); }
  }
  const profileDialog = get("profile-dialog");
  const profileForm = get("profile-form");
  const profileIcon = get("open-profile").querySelector("svg").cloneNode(true);
  const profileName = get("profile-name");
  const profilePhoto = get("profile-photo");
  const profileStatus = get("profile-status");
  let refreshingProfile = false;
  window.addEventListener("focus", async () => {
    if (!user || profileDialog.open || refreshingProfile) return;
    const original = serverProfile;
    const session = credential;
    refreshingProfile = true;
    try {
      const current = await api("session");
      if (current.username && !profileDialog.open && serverProfile === original && credential === session) account(current);
    } catch {} finally { refreshingProfile = false; }
  });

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
    if (!chosenPhoto && !userPhoto) get("profile-preview").replaceChildren(avatar(profileName.value, ""));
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

  // v3 stores the account library as a compact JSON payload.
  // Firestore account rules provide access control; this is not end-to-end encryption.
  function libraryPayload(payload, snapshot) {
    if (payload) {
      if (payload.startsWith("v1.")) throw Error("Esta conta possui uma cópia antiga protegida por senha. A cópia antiga não foi alterada.");
      try {
        const binary = atob(payload.slice(3));
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        const value = JSON.parse(new TextDecoder().decode(bytes));
        if (payload.startsWith("v2.")) {
          if (!Array.isArray(value)) throw Error();
          return { sources: value, viewing: [], watched: [], favorites: [], preferences: {} };
        }
        if (!payload.startsWith("v3.") || !value || !Array.isArray(value.sources)
            || !Array.isArray(value.viewing) || !Array.isArray(value.watched)
            || !Array.isArray(value.favorites) || !value.preferences || typeof value.preferences !== "object") throw Error();
        const viewing = value.viewing.filter(item => item && !item.local
          && typeof item.key === "string" && item.key.length <= 1100
          && typeof item.title === "string" && item.title.length <= 300
          && Number.isFinite(item.position) && item.position >= 3 && Number.isFinite(item.updated)
          && (item.key.startsWith("series:") || item.key.startsWith("movie:")
            || (typeof item.url === "string" && /^https:\/\//u.test(item.url) && !item.url.includes("?"))))
          .sort((left, right) => right.updated - left.updated).slice(0, 120);
        const watched = value.watched.filter(item => typeof item === "string" && item.length < 1100).slice(-300);
        const favorites = value.favorites.filter(item => typeof item === "string" && /^[a-f0-9]{16}$/u.test(item)).slice(-500);
        return { sources: value.sources, viewing, watched, favorites,
          preferences: { autoplayNext: value.preferences.autoplayNext === "on" || value.preferences.autoplayNext === "off"
            ? value.preferences.autoplayNext : null } };
      } catch (error) {
        if (error.message?.includes("cópia antiga")) throw error;
        throw Error("Cópia inválida ou danificada.");
      }
    }
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    if (bytes.length > 307000) throw Error("A biblioteca ultrapassa o tamanho máximo da cópia.");
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return "v3." + btoa(binary);
  }

  function accountLibrarySnapshot(accountId) {
    const read = key => {
      try { const value = JSON.parse(localStorage.getItem(window.brisaAccountStorageKey(key)) || "null"); return Array.isArray(value) ? value : []; }
      catch { return []; }
    };
    const viewing = read("brisa-play-progress-v1").filter(item => item && !item.local
      && typeof item.key === "string" && typeof item.title === "string"
      && Number.isFinite(item.position) && item.position >= 3 && Number.isFinite(item.updated)
      && (item.key.startsWith("series:") || item.key.startsWith("movie:")
        || (typeof item.url === "string" && /^https:\/\//u.test(item.url) && !item.url.includes("?"))))
      .sort((left, right) => right.updated - left.updated).slice(0, 120);
    const watched = read("brisa-play-watched-v1").filter(value => typeof value === "string" && value.length < 1100).slice(-300);
    const favorites = read("brisa-play-saved-titles-v1").filter(value => typeof value === "string" && /^[a-f0-9]{16}$/u.test(value)).slice(-500);
    return { sources: librarySnapshot(accountId), viewing, watched, favorites,
      preferences: { autoplayNext: localStorage.getItem(window.brisaAccountStorageKey("brisa-play-next-episode-v1")) } };
  }

  function mergeAccountLibrary(owner, remote) {
    const plan = mergeLibrary(owner, remote.sources);
    const current = accountLibrarySnapshot(owner);
    const viewing = new Map(remote.viewing.map(item => [item.key, item]));
    for (const item of current.viewing) {
      const previous = viewing.get(item.key);
      if (!previous || item.updated > previous.updated) viewing.set(item.key, item);
    }
    const snapshot = {
      sources: plan.sources,
      viewing: [...viewing.values()].sort((x,y) => y.updated-x.updated).slice(0,120),
      watched: [...new Set([...remote.watched, ...current.watched])].slice(-300),
      favorites: [...new Set([...remote.favorites, ...current.favorites])].slice(-500),
      preferences: { ...remote.preferences,
        ...(current.preferences.autoplayNext === "on" || current.preferences.autoplayNext === "off"
          ? { autoplayNext: current.preferences.autoplayNext } : {}) }
    };
    return { snapshot, added: plan.added, apply() {
      plan.apply();
      localStorage.setItem(window.brisaAccountStorageKey("brisa-play-progress-v1"), JSON.stringify(snapshot.viewing));
      localStorage.setItem(window.brisaAccountStorageKey("brisa-play-watched-v1"), JSON.stringify(snapshot.watched));
      localStorage.setItem(window.brisaAccountStorageKey("brisa-play-saved-titles-v1"), JSON.stringify(snapshot.favorites));
      if (snapshot.preferences.autoplayNext === "on" || snapshot.preferences.autoplayNext === "off")
        localStorage.setItem("brisa-play-next-episode-v1", snapshot.preferences.autoplayNext);
      window.dispatchEvent(new CustomEvent("brisa-account-library-imported", { detail: snapshot }));
    } };
  }

  const syncDetails = get("library-sync");
  const syncForm = get("library-sync-form");
  const syncStatus = get("library-sync-status");
  function setSyncStatus(value) { lastSyncStatus = value; syncStatus.textContent = value; }
  profileDialog.addEventListener("close", () => {
    syncDetails.open = false;
  });
  async function syncAccountLibrary(silent = false) {
    const profile = serverProfile, accountId = profile?.accountId;
    if (!profile?.email || !/^[a-f0-9]{64}$/u.test(accountId)) return;
    if (syncAuthBlocked) {
      if (!silent) setSyncStatus("A sessão do Google expirou. Saia da conta e entre novamente para retomar a sincronização.");
      return;
    }
    if (syncRunning) { syncPending = true; return; }
    syncRunning = true;
    const attempt = ++syncAttempt;
    const check = () => {
      if (attempt !== syncAttempt || serverProfile?.accountId !== accountId) throw Error("A conta mudou. Sincronize novamente.");
    };
    if (!silent) setSyncStatus("Sincronizando listas, favoritos e histórico…");
    try {
      let result;
      try {
        result = await api("library", { action: "read", accountId });
      } catch (error) {
        // A desktop access token can expire before its Firebase refresh token.
        // Renew it once, then retry the library request without creating a retry loop.
        const saved = credential;
        if (error.status !== 401 || !desktop || !saved?.refresh) throw error;
        const restored = await api("resume", { refresh: saved.refresh });
        if (saved !== credential || !sessionCredential(restored) || restored.accountId !== accountId)
          throw error;
        rememberSession({ ...restored, profileScope: saved.profileScope });
        clearTimeout(autoSyncTimer);
        autoSyncTimer = null;
        lastAutoSyncAccount = accountId;
        lastAutoSyncAt = Date.now();
        account(restored);
        result = await api("library", { action: "read", accountId });
      }
      const { payload, revision } = result;
      if (typeof payload !== "string" || typeof revision !== "string" || !!payload !== !!revision) throw Error("Cópia inválida.");
      const remote = payload ? libraryPayload(payload) : { sources: [], viewing: [], watched: [], favorites: [], preferences: {} };
      check();
      const mergeBase = JSON.stringify(accountLibrarySnapshot(accountId));
      const plan = mergeAccountLibrary(accountId, remote);
      const encoded = libraryPayload(null, plan.snapshot);
      check();
      if (encoded !== payload) await api("library", { action: "save", accountId, revision, payload: encoded });
      check();
      if (mergeBase !== JSON.stringify(accountLibrarySnapshot(accountId))) {
        syncPending = true;
        return;
      }
      window.__brisaCloudApplying = true;
      try { plan.apply(); } finally { window.__brisaCloudApplying = false; }
      lastAutoSyncAccount = accountId;
      lastAutoSyncAt = Date.now();
      if (!silent) setSyncStatus("Sincronização concluída · " + plan.snapshot.sources.length + " fontes · "
        + plan.snapshot.viewing.length + " itens em Continuar assistindo · " + plan.snapshot.favorites.length + " favoritos.");
    } catch (error) {
      if (error.status === 409) syncPending = true;
      if (error.status === 401) {
        syncAuthBlocked = true;
        syncPending = false;
        setSyncStatus("A sessão do Google expirou ou foi revogada. Saia da conta e entre novamente para retomar a sincronização.");
      } else {
        setSyncStatus((silent ? "A sincronização automática falhou: " : "") + (error.status === 404
          ? "O servidor ainda não oferece sincronização." : error.message || "Falha na sincronização."));
      }
    } finally {
      syncRunning = false;
      if (syncPending && !syncAuthBlocked) { syncPending = false; scheduleAutoSync(false); }
    }
  }

  function scheduleAutoSync(immediate = false) {
    if (syncAuthBlocked || !serverProfile?.accountId || !serverProfile?.email) return;
    if (autoSyncTimer && !immediate) return;
    clearTimeout(autoSyncTimer);
    const wait = immediate ? 1200 : Math.max(8000, 60_000 - (Date.now() - lastAutoSyncAt));
    autoSyncTimer = window.setTimeout(() => {
      autoSyncTimer = null;
      if (syncAuthBlocked || !serverProfile?.accountId || !serverProfile?.email) return;
      void syncAccountLibrary(true);
    }, wait);
  }

  syncForm.addEventListener("submit", event => {
    event.preventDefault();
    if (syncRunning) return;
    void syncAccountLibrary(false);
  });
  window.addEventListener("brisa-library-changed", () => scheduleAutoSync(false));

  function showProfile() {
    if (!user) { void openDialog(true); return; }
    get("profile-account").textContent = serverProfile.email || "";
    syncDetails.hidden = !serverProfile.email || !/^[a-f0-9]{64}$/u.test(serverProfile.accountId);
    profileName.value = user;
    profilePhoto.value = "";
    chosenPhoto = "";
    profileStatus.textContent = Object.keys(localProfile).length ? localProfileNotice : "";
    syncStatus.textContent = lastSyncStatus;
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
  const localProfileNotice = "Perfil salvo neste dispositivo. O servidor ainda não aceita alterações de perfil.";
  profileForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = profileForm.querySelector('button[type="submit"]');
    if (submit.disabled || !serverProfile) return;
    const original = serverProfile;
    const keys = profileKeys();
    const username = profileName.value.trim();
    if (!username) { profileStatus.textContent = "Digite seu nome."; return; }
    const changes = { ...localProfile };
    if (username !== user) changes.username = username;
    if (chosenPhoto) changes.photo = chosenPhoto;
    if (!Object.keys(changes).length) { profileStatus.textContent = "Perfil atualizado."; return; }
    submit.disabled = true;
    profileStatus.textContent = "Salvando…";
    try {
      let updated;
      try {
        updated = await api("profile", changes);
      } catch (error) {
        if (error.status !== 404 || !keys.length || serverProfile !== original) throw error;
        try { localStorage.setItem(keys[0], JSON.stringify(changes)); }
        catch { throw Error("Não foi possível salvar o perfil neste dispositivo."); }
      }
      if (serverProfile !== original) return;
      if (updated) {
        for (const key of keys) {
          try { localStorage.removeItem(key); } catch {}
        }
      }
      account(updated || original);
      if (!profileDialog.open) return;
      profileName.value = user;
      chosenPhoto = "";
      profilePhoto.value = "";
      get("profile-preview").replaceChildren(avatar(user, userPhoto));
      profileStatus.textContent = updated ? "Perfil salvo." : localProfileNotice;
    } catch (error) {
      profileStatus.textContent = error.message || "Não foi possível salvar seu perfil.";
    } finally { submit.disabled = false; }
  });
  get("party-logout").addEventListener("click", logout);
  get("room-logout").addEventListener("click", () => { profileDialog.close(); void logout(); });
  window.addEventListener("storage", event => {
    if (serverProfile && profileKeys().includes(event.key)) {
      if (!profileDialog.open) account(serverProfile);
      return;
    }
    if (!desktop || event.key !== storedSessionKey) return;
    if (event.newValue === null) {
      credential = null;
      resetPair();
      if (room) closeRoom();
      account(null);
    } else {
      let next;
      try { next = sessionCredential(JSON.parse(event.newValue)); } catch {}
      if (!next) return;
      const sameAccount = credential?.access === next.access || (next.profileScope && credential?.profileScope === next.profileScope);
      credential = next;
      if (!sameAccount) {
        profileDialog.close();
        if (room) closeRoom();
        account(null);
      }
      if (!profileDialog.open) void connectAccount(false);
    }
  });
  const friends = get("party-friends");
  const friendsList = get("friends-list");
  const friendsStatus = get("friends-status");
  const friendCode = get("friend-code");
  const friendSearch = get("friend-search");
  const friendSearchResults = get("friend-search-results");
  let friendsRevision = 0;
  function resetFriends() {
    friendsRevision++;
    friends.open = false;
    friends.hidden = !serverProfile?.accountId || !!pairId;
    friendCode.textContent = friendsStatus.textContent = get("friend-target").value = friendSearch.value = "";
    friendsList.replaceChildren();
    friendSearchResults.replaceChildren();
    (room ? get("room-status") : get("party-status")).before(friends);
  }

  function friendButton(item, title, run, primary = false) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = title;
    if (primary) element.className = "primary";
    element.addEventListener("click", run);
    item.append(element);
  }

  async function registerFriendProfile() {
    const current = serverProfile;
    if (!current?.accountId || friendProfileSyncAccount === current.accountId || friendProfileSyncPromise) return;
    const accountId = current.accountId;
    friendProfileSyncPromise = api("friends", { accountId, action: "list" })
      .then(() => { if (serverProfile?.accountId === accountId) friendProfileSyncAccount = accountId; })
      .catch(error => { console.warn("Brisa friend profile registration failed:", error.message); })
      .finally(() => {
        friendProfileSyncPromise = null;
        if (serverProfile?.accountId && serverProfile.accountId !== accountId) void registerFriendProfile();
      });
    return friendProfileSyncPromise;
  }

  async function loadFriends(action = "list", data = {}) {
    if (!friends.open || !serverProfile) return;
    const revision = ++friendsRevision;
    friendsStatus.textContent = action === "search" ? "Buscando…" : "Atualizando…";
    try {
      const result = await api("friends", { accountId: serverProfile.accountId, action, ...data });
      if (revision !== friendsRevision) return;
      friendCode.textContent = result.code;
      if (action === "request") get("friend-target").value = "";
      friendsStatus.textContent = action === "search" ? (result.searchResults?.length ? "" : "Nenhuma pessoa encontrada.") :
        action === "invite" ? "Convite enviado." :
        result.contacts.length ? "" : "Você ainda não tem amigos ou pedidos.";
      if (action === "search") {
        friendSearchResults.replaceChildren();
        for (const person of result.searchResults ?? []) {
          const item = document.createElement("li");
          const label = document.createElement("span");
          label.textContent = person.name;
          if (person.photo) {
            const photo = document.createElement("img");
            photo.src = person.photo;
            photo.alt = "";
            photo.loading = "lazy";
            photo.className = "friend-avatar";
            item.append(photo);
          }
          item.append(label);
          if (person.status === "available") friendButton(item, "Adicionar", () => loadFriends("request", { targetAccountId: person.accountId }), true);
          else if (person.status === "sent") label.textContent += " · Pedido enviado";
          else if (person.status === "received") label.textContent += " · Enviou um pedido para você";
          else label.textContent += " · Já é seu amigo";
          friendSearchResults.append(item);
        }
        return;
      }
      friendsList.replaceChildren();
      for (const { id, name, photo, status, invitation, onlineRoom } of result.contacts) {
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = name;
        if (photo) {
          const image = document.createElement("img");
          image.src = photo;
          image.alt = "";
          image.loading = "lazy";
          image.className = "friend-avatar";
          item.append(image);
        }
        item.append(label);
        const remove = () => loadFriends("remove", { id });
        if (status === "received") {
          label.textContent += " · Pedido de amizade";
          friendButton(item, "Aceitar", () => loadFriends("accept", { id }), true);
          friendButton(item, "Recusar", remove);
        } else if (status === "sent") {
          label.textContent += " · Pedido enviado";
          friendButton(item, "Cancelar pedido", remove);
        } else {
          if (onlineRoom && !room) {
            label.textContent += " · Em uma sala";
            friendButton(item, "Entrar na sala", () => enterRoom(false, { code: onlineRoom.code }), true);
          } else if (onlineRoom) label.textContent += " · Em uma sala";
          if (invitation) {
            label.textContent += (invitation.incoming ? " · Convidou você" : " · Convite enviado") +
              " até " + new Date(invitation.expires).toLocaleTimeString("pt-BR");
            if (invitation.incoming && !room) friendButton(item, "Aceitar convite", () => enterRoom(false, {
              friend: id, invitation: invitation.id, accountId: serverProfile.accountId,
            }), true);
            friendButton(item, invitation.incoming ? "Recusar convite" : "Cancelar convite",
              () => loadFriends("dismiss", { id, invitation: invitation.id }));
          } else if (isHost()) friendButton(item, "Convidar para a sala", () => loadFriends("invite", { id, code: room.code }));
          friendButton(item, "Remover amigo", () => {
            if (confirm("Remover " + name + " da sua lista de amigos?")) remove();
          });
        }
        friendsList.append(item);
      }
      if (action === "request" && friendSearch.value.trim().length >= 2) {
        void loadFriends("search", { query: friendSearch.value.trim() });
      }
    } catch (error) {
      if (revision === friendsRevision) friendsStatus.textContent = error.status === 404
        ? "Lista indisponível. Confira se o servidor já oferece amizades." : error.message;
    }
  }
  friends.addEventListener("toggle", () => { if (friends.open) void loadFriends(); });
  get("refresh-friends").addEventListener("click", () => loadFriends());
  get("friend-search-submit").addEventListener("click", () => {
    const query = friendSearch.value.trim();
    if (query.length < 2) { friendsStatus.textContent = "Digite pelo menos 2 caracteres."; return; }
    void loadFriends("search", { query });
  });
  friendSearch.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); get("friend-search-submit").click(); }
  });
  get("friend-request").addEventListener("submit", event => {
    event.preventDefault();
    void loadFriends("request", { code: get("friend-target").value });
  });
  get("copy-friend-code").addEventListener("click", async () => {
    if (!friendCode.textContent) return;
    try {
      await navigator.clipboard.writeText(friendCode.textContent);
      friendsStatus.textContent = "Código copiado.";
    } catch { friendsStatus.textContent = "Selecione o código acima para copiar."; }
  });

  if (!desktop && !pairId && !invited) {
    void api("session").then(current => {
      if (current.username && !user && !dialog.open) account(current);
    }).catch(() => {});
  }
  join.addEventListener("submit", event => {
    event.preventDefault();
    void enterRoom(event.submitter?.value === "create");
  });
  async function enterRoom(creating, invitation) {
    if (!user || room || joining) return;
    const invite = get("join-code");
    const code = invite.value.trim();
    if (!creating && !invitation && !code) { message("Informe o código do convite.", true); invite.focus(); return; }
    const playback = creating ? currentShare() : null;
    const currentVideo = session;
    const alias = get("party-alias").value;
    const buttons = join.querySelectorAll('button[type="submit"]');
    let stage = "request";
    joining = true;
    buttons.forEach(button => { button.disabled = true; });
    try {
      const started = performance.now();
      const result = await api(creating ? "create" : "join", {
        code, alias, ...invitation,
        ...(playback && { playback }),
      });
      stage = "initialize";
      room = { code: result.code, alias, createdHere: creating, cursor: 0, accepted: "", revision: 0, failures: 0 };
      const active = room;
      if (result.playback && sourceIsLocal(result.playback.source)) room.accepted = sourceKey(result.playback.source);
      dialog.close();
      resetFriends();
      roomPanel.hidden = false;
      playerBox.classList.add("room-active");
      showDock(true);
      get("room-code").textContent = result.code.slice(0, 6).toUpperCase();
      resetReply(); unread.hidden = true;
    get("room-chat").replaceChildren();
      get("chat-message").value = "";
      updateRoom(result, snapshotTime(started));
      if (result.playback && room.accepted !== sourceKey(result.playback.source)) {
        message("O anfitrião compartilhou “" + result.playback.source.title + "”. Clique em Abrir vídeo compartilhado para assistir.");
      } else if (!result.playback) {
        message(creating
          ? "Sala criada. Compartilhe o vídeo atual pelo botão de transmissão."
          : "Sala aberta. Aguarde o anfitrião compartilhar um vídeo compatível.");
      }
      get("copy-code").focus({ preventScroll: true });
      dock.scrollIntoView({ block: "nearest" });
      if (creating && playback && !result.playback && session === currentVideo) {
        stage = "share";
        await shareCurrentVideo();
      } else if (creating && currentVideo && !playback) {
        message("Sala criada. O vídeo atual não pôde ser identificado para compartilhamento.", true);
      }
      stage = "poll";
      schedulePoll(active);
    } catch (error) {
      console.warn("[Brisa room] falha ao abrir sala", {
        operation: creating ? "create" : "join", stage,
        status: error.status ?? null, name: error.name, message: error.message,
      });
      message(error.message, true);
    }
    finally {
      joining = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  function send(action, data = {}) {
    if (!room) return Promise.reject(new Error("Entre na sala para continuar."));
    return api("r/" + room.code + "/" + action, data);
  }

  function schedulePoll(active, delay) {
    if (!active || room !== active || active.polling || active.suspended) return;
    clearTimeout(active.timer);
    const interval = active.failures ? Math.min(15_000, 2_000 * 2 ** (active.failures - 1))
      : active.accepted === sourceKey(active.state?.playback?.source) ? 600
      : voiceEnabled || (!document.hidden && !dock.hidden) ? 1_250 : 6_000;
    active.timer = window.setTimeout(() => void poll(active), delay ?? interval);
  }

  window.addEventListener("online", () => schedulePoll(room, 0));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !room?.failures) schedulePoll(room, 0);
  });

  async function poll(active) {
    if (active !== room || active.polling) return;
    active.polling = true;
    let started = performance.now();
    let rejoined = false;
    try {
      let state;
      try {
        state = await send("state", { after: active.cursor });
      } catch (error) {
        if (error.status !== 404 || active !== room) throw error;
        started = performance.now();
        state = await api("join", { code: active.code, alias: active.alias });
        rejoined = true;
      }
      if (active !== room) return;
      const received = snapshotTime(started);
      if (active.failures) message("");
      active.failures = 0;
      if (rejoined && voiceEnabled) {
        for (const [id, peer] of peers) removePeer(id, peer);
        try { await send("voice", { enabled: true }); }
        catch {
          if (active !== room) return;
          stopVoice();
          message("O áudio perdeu a conexão. Ative Ouvir sala novamente.", true);
        }
      }
      if (active !== room) return;
      updateRoom(state, received);
    } catch (error) {
      if (active !== room) return;
      if ([401, 403, 404, 409].includes(error.status)) {
        console.warn("[Brisa room] sala fechada após falha de reconexão", {
          code: active.code, status: error.status, message: error.message,
          failures: active.failures,
        });
        closeRoom();
        void openDialog().then(() => { if (!room) message(error.message, true); });
        return;
      }
      if (active.correction) resetPlaybackSync(active);
      if (!active.failures++) message("Reconectando à sala…", true);
      refreshRoomControls();
    } finally {
      active.polling = false;
      schedulePoll(active);
    }
  }

  function snapshotTime(started) {
    const now = performance.now();
    return now - Math.min(750, Math.max(0, (now - started) / 2));
  }

  function isHost(active = room) {
    if (active?.state && !("host" in active.state)) return active.createdHere;
    return !!active?.state?.host && active.state.host === active.state.self;
  }

  function updateRoom(state, received = performance.now()) {
    if (!room) return;
    const previousCursor = room.cursor;
    const previousPlayback = room.state?.playback;
    room.cursor = Math.max(previousCursor, state.cursor);
    const newerPlayback = (room.state?.playback?.revision ?? 0) > (state.playback?.revision ?? 0);
    room.state = newerPlayback ? { ...state, playback: room.state.playback, now: room.state.now } : state;
    if (!newerPlayback) room.received = received;
    const playback = room.state.playback;
    if (previousPlayback && playback && room.accepted === sourceKey(previousPlayback.source)
        && sourceKey(previousPlayback.source) !== sourceKey(playback.source)
        && sameAddonTitle(previousPlayback.source, playback.source)) {
      room.accepted = sourceKey(playback.source);
      const tvState = globalThis.brisaRoomMedia?.state?.();
      const position = playback.position + (playback.paused ? 0
        : Math.max(0, room.state.now - playback.updated + performance.now() - room.received) / 1000);
      if (tvState?.remote) void globalThis.brisaRoomMedia.sync(playback.source, position, playback.paused);
      else void globalThis.brisaRoomMedia.open(playback.source, playback.position).catch(error => {
        if (room && room.accepted === sourceKey(playback.source)) message(error.message, true);
      });
    }
    const members = get("room-members");
    const signature = JSON.stringify([state.self, state.host, state.members]);
    if (members.dataset.state !== signature) {
      participants.textContent = state.members.length === 1 ? "1 participante" : state.members.length + " participantes";
      members.dataset.state = signature;
      members.replaceChildren(...state.members.map(member => {
        const person = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = member.name + (member.peer === state.host ? " (anfitrião)" : "")
          + (member.peer === state.self ? " (você)" : "");
        person.append(avatar(member.name, member.photo), label);
        if (member.voice) {
          const voice = document.createElement("span");
          voice.className = "member-voice";
          voice.textContent = "Mic ligado";
          voice.setAttribute("aria-label", "Microfone ligado");
          person.append(voice);
        }
        return person;
      }));
    }
    const chat = get("room-chat");
    const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 28;
    let hasNewChat = false;
    for (const item of state.messages) {
      if (item.id <= previousCursor) continue;
      hasNewChat = true;
      const previous = chat.lastElementChild;
      const line = createChatLine(item, state.self, true, previous);
      chat.append(line);
      recentChatItems.push(item);
      while (recentChatItems.length > 60) recentChatItems.shift();
      showOverlayMessage(item, state.self);
    }
    while (chat.childElementCount > 60) chat.firstElementChild.remove();
    if (atBottom) { chat.scrollTop = chat.scrollHeight; unread.hidden = true; }
    else if (hasNewChat) { unread.textContent = "Novas mensagens ↓"; unread.hidden = false; }
    refreshRoomControls();
    applyPlayback();
    if (voiceEnabled) void updateVoice(state).catch(() => message("A voz perdeu a conexão. Ative Ouvir sala novamente.", true));
  }

  function closeRoom() {
    clearTimeout(room?.timer);
    clearTimeout(room?.sourceTimer);
    if (room?.correction) resetPlaybackSync(room);
    room = null;
    clearOverlay();
    recentChatItems.length = 0;
    document.body.dataset.chatMode = "";
    resetFriends();
    stopVoice();
    releaseControls();
    acceptVideo.hidden = true;
    roomPanel.hidden = true;
    playerBox.classList.remove("room-active");
    showDock(false);
    get("room-status").textContent = "";
  }

  function refreshRoomControls() {
    const host = isHost();
    shareVideo.hidden = !host;
    shareVideo.disabled = !host || !!(room.failures || room.command);
    const enabled = host && !room.failures && !room.command;
    for (const id of ["room-play", "room-pause", "room-back", "room-forward"]) get(id).disabled = !enabled;
    if (get("shared-controls").hidden) return;
    mediaPlay.hidden = !host;
    skipBack.hidden = !host;
    skipForward.hidden = !host;
  }

  function releaseControls() {
    if (room?.correction) resetPlaybackSync(room);
    get("shared-controls").hidden = true;
    unlockVideo.hidden = true;
    mediaPlay.hidden = false;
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
  window.addEventListener("pagehide", () => {
    stopVoice();
    if (!room) return;
    room.suspended = true;
    clearTimeout(room.timer);
    if (room.correction) resetPlaybackSync(room);
  });
  window.addEventListener("pageshow", () => {
    if (!room?.suspended) return;
    room.suspended = false;
    schedulePoll(room, 0);
  });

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
      const replying = replyId;
      await send("chat", { message: text, replyTo: replying });
      if (replyId === replying) resetReply();
      if (input.value.trim() === text) input.value = "";
    } catch (error) { message(error.message, true); }
  });

  function currentShare() {
    const entry = session?.entry;
    const addon = globalThis.brisaRoomMedia?.describe?.();
    // Add-on playback is identified by catalog metadata, never by its temporary stream URL.
    // If its descriptor is unavailable, fail locally instead of sending a URL-shaped payload.
    if (entry?.mediaInfo) {
      if (!addon) return null;
      const state = globalThis.brisaRoomMedia?.state?.() ?? { position: video.currentTime, paused: video.paused };
      return { source: addon, position: state.position, paused: state.paused };
    }
    if (addon) {
      const state = globalThis.brisaRoomMedia?.state?.() ?? { position: video.currentTime, paused: video.paused };
      return { source: addon, position: state.position, paused: state.paused };
    }
    const url = entry && makeSource(entry.url);
    if (!url || url.search || url.port || url.href.length > 2048 || url.origin === officialServer) return null;
    const host = url.hostname.replace(/\.$/u, "");
    if (!host.includes(".") || /^[\d.]+$/u.test(host) || /\.(?:invalid|test)$/iu.test(host)
        || !(entry.mode === "live" ? /\.m3u8$/iu : /\.(?:m3u8|mp4|webm)$/iu).test(url.pathname)) return null;
    const state = globalThis.brisaRoomMedia?.state?.() ?? { position: video.currentTime, paused: video.paused };
    return {
      source: { url: url.href, mode: entry.mode, title: entry.title },
      position: state.position, paused: state.paused,
    };
  }

  function sourceKey(source) {
    return source?.kind === "addon"
      ? JSON.stringify(["addon", source.contentKey || source.type + ":" + source.id,
        Number.isInteger(source.season) && Number.isInteger(source.episode) ? [source.season, source.episode] : source.episodeId ?? null])
      : source?.key || source?.url || "";
  }

  function sourceIsLocal(source) {
    return source?.kind === "addon"
      ? Boolean(globalThis.brisaRoomMedia?.matches?.(source))
      : source?.url === session?.entry.url;
  }

  function sameAddonTitle(first, second) {
    return first?.kind === "addon" && second?.kind === "addon"
      && (first.contentKey || first.type + ":" + first.id) === (second.contentKey || second.type + ":" + second.id);
  }

  shareVideo.addEventListener("click", shareCurrentVideo);

  async function shareCurrentVideo() {
    if (!isHost() || room.failures || room.command) return;
    const playback = currentShare();
    if (!playback) {
      message("O vídeo atual não pertence a um complemento compatível e não pode ser compartilhado por identificação.", true);
      return;
    }
    await changePlayback({ action: "share", ...playback });
  }

  async function changePlayback(data) {
    const active = room;
    const started = performance.now();
    active.command = true;
    if (active.correction) resetPlaybackSync(active);
    refreshRoomControls();
    try {
      const result = await send("playback", data);
      if (room !== active) return;
      if (data.action === "share") {
        active.accepted = sourceKey(result.playback?.source ?? data.source);
        message("Vídeo compartilhado.");
      }
      if (result.playback?.revision >= (active.state.playback?.revision ?? 0)) {
        active.state = { ...active.state, playback: result.playback, now: result.now };
        active.received = snapshotTime(started);
      }
    } catch (error) {
      if (room === active) message(error.message || "Não foi possível atualizar o vídeo da sala.", true);
    } finally {
      active.command = false;
      if (room === active) {
        refreshRoomControls();
        applyPlayback();
      }
    }
  }

  window.addEventListener("brisa-play-local-source", event => {
    const source = room?.state?.playback?.source;
    if (room && isHost()) {
      const current = currentShare();
      if (current && sourceKey(current.source) !== sourceKey(source)) {
        void changePlayback({ action: "share", ...current });
        return;
      }
    }
    if (!room?.accepted || event.detail === source?.url || source?.kind === "addon" && sourceIsLocal(source)) return;
    room.accepted = "";
    releaseControls();
  });

  acceptVideo.addEventListener("click", () => {
    const current = room?.state?.playback;
    if (!current) return;
    room.accepted = sourceKey(current.source);
    if (current.source.kind === "addon") {
      const active = room;
      const open = globalThis.brisaRoomMedia?.open;
      if (typeof open !== "function") {
        room.accepted = "";
        message("O player deste Brisa não oferece compartilhamento por complemento.", true);
        return;
      }
      message("Consultando o mesmo complemento instalado neste Brisa…");
      clearTimeout(active.sourceTimer);
      active.sourceTimer = setTimeout(() => {
        if (room !== active || active.accepted !== sourceKey(current.source) || sourceIsLocal(current.source)) return;
        active.accepted = "";
        releaseControls();
        message("Este complemento não encontrou o título ou episódio. Confira se a mesma lista está instalada e ativa e tente abrir novamente.", true);
      }, 35_000);
      void open(current.source, current.position).then(() => {
        if (room === active) {
          schedulePoll(active, 0);
          applyPlayback();
        }
      }).catch(error => {
        if (room === active) {
          clearTimeout(active.sourceTimer);
          active.accepted = "";
          releaseControls();
          message(error.message || "Não foi possível abrir esta fonte instalada.", true);
        }
      });
      hideChat();
      get("screen").scrollIntoView({ block: "nearest" });
      return;
    }
    schedulePoll(room, 0);
    applyPlayback();
    if (!current.paused) playSharedVideo(room, session);
    hideChat();
    get("screen").scrollIntoView({ block: "nearest" });
  });

  function playSharedVideo(active, currentVideo) {
    void video.play().catch(error => {
      if (room === active && session === currentVideo && !active.state.playback?.paused
          && error.name === "NotAllowedError") unlockVideo.hidden = false;
    });
  }

  function applyPlayback() {
    const playback = room?.state?.playback;
    if (!playback || room.command || room.suspended) return;
    const { source } = playback;
    const key = sourceKey(source);
    const accepted = room.accepted === key;
    acceptVideo.hidden = accepted;
    acceptVideo.textContent = "Abrir " + source.title;
    if (!accepted) {
      if (session?.fromRoom) stop();
      releaseControls();
      return;
    }
    if (source.kind === "addon") {
      if (!sourceIsLocal(source)) return;
    } else {
      const url = makeSource(source.url);
      if (!url) return;
      if (session?.entry.url !== url.href) {
        const entry = remoteEntry(url, source.mode, source.title);
        start(entry, 0, 0, false, true);
      }
    }
    stopButton.hidden = true;
    get("shared-controls").hidden = false;
    refreshRoomControls();
    refreshSeek();
    if (video.readyState < 1 || session?.failed) return;
    clearTimeout(room.sourceTimer);
    if (tvRequest?.playing) {
      if (room.correction) resetPlaybackSync(room);
      syncRoomClock();
      return;
    }
    syncRoomClock();
    if (playback.paused) {
      video.pause();
      unlockVideo.hidden = true;
    } else if (video.paused && !video.ended && unlockVideo.hidden) {
      playSharedVideo(room, session);
    }
  }

  // Keep correcting between polls without another timer or writes to the server.
  function syncRoomClock() {
    const playback = room?.state?.playback;
    if (!room || room.command || room.failures || room.suspended) return;
    const tvState = globalThis.brisaRoomMedia?.state?.();
    if (tvState?.remote) {
      if (!isHost() && playback && room.accepted === sourceKey(playback.source)
          && sourceIsLocal(playback.source)) {
        if (tvState.paused !== playback.paused) {
          void globalThis.brisaRoomMedia.control(playback.paused ? "pause" : "resume");
        }
        if (playback.source.mode === "vod" && performance.now() - (room.lastTvCorrection || 0) >= 2_500) {
          const elapsed = Math.max(0, room.state.now - playback.updated + performance.now() - room.received) / 1000;
          const expected = playback.position + (playback.paused ? 0 : elapsed);
          if (Math.abs(expected - tvState.position) > (tvState.receiver ? 2 : 8)) {
            room.lastTvCorrection = performance.now();
            void globalThis.brisaRoomMedia.control("seek", expected);
          }
        }
        return;
      }
    }
    if (isHost() && tvState?.remote) {
      const current = currentShare();
      if (current && (!playback || sourceKey(current.source) !== sourceKey(playback.source))) {
        void changePlayback({ action: "share", ...current });
        return;
      }
      if (playback && performance.now() - (room.lastTvSync || 0) >= 1_000) {
        room.lastTvSync = performance.now();
        void changePlayback({ action: "sync", source: sourceKey(playback.source),
          position: tvState.position, paused: tvState.paused });
      }
    }
    if (!playback || room.command || room.failures || room.suspended ||
        room.accepted !== sourceKey(playback.source) || !sourceIsLocal(playback.source) ||
        session.failed || playback.source.mode !== "vod" || video.readyState < 1) return;
    if (tvRequest?.playing) return;
    const elapsed = Math.max(0, room.state.now - playback.updated + performance.now() - room.received) / 1000;
    const expected = playback.position + (playback.paused ? 0 : elapsed);
    const changed = room.revision !== playback.revision || room.videoSession !== session;
    alignPlayback(room, expected, playback.paused, changed);
    room.revision = playback.revision;
    room.videoSession = session;
  }

  video.addEventListener("timeupdate", syncRoomClock);
  video.addEventListener("canplay", syncRoomClock);
  video.addEventListener("loadedmetadata", applyPlayback);
  unlockVideo.addEventListener("click", async () => {
    const active = room;
    const currentVideo = session;
    if (!active?.accepted || active.state.playback?.paused) return;
    try {
      await video.play();
      if (room === active && session === currentVideo) {
        unlockVideo.hidden = true;
        applyPlayback();
      }
    } catch {
      if (room === active && session === currentVideo) message("Não foi possível iniciar o vídeo neste aparelho.", true);
    }
  });
  for (const [id, action, delta] of [
    ["room-play", "play"], ["room-pause", "pause"], ["room-back", "seek", -10], ["room-forward", "seek", 10],
  ]) {
    get(id).addEventListener("click", () => {
      const playback = room?.state?.playback;
      if (!isHost() || room.failures || room.command || !playback
          || room.accepted !== sourceKey(playback.source) || !sourceIsLocal(playback.source)) return;
      const tvState = globalThis.brisaRoomMedia?.state?.();
      if (tvState?.remote) {
        const position = action === "seek" ? Math.max(0, tvState.position + delta) : tvState.position;
        const paused = action === "seek" ? tvState.paused : action === "pause";
        const control = action === "seek" ? "seek" : action === "play" ? "resume" : action;
        void globalThis.brisaRoomMedia.control(control).then(ok => {
          if (ok) void changePlayback({ action: "sync", source: sourceKey(playback.source), position, paused });
        });
        return;
      }
      const range = playback.source.mode === "vod" ? seekRange() : null;
      if (action === "seek" && !range) return;
      let position = video.currentTime;
      if (action === "seek") {
        position = Math.max(range[0], Math.min(range[1], position + delta));
        video.currentTime = position;
      } else if (action === "play") {
        if (video.ended && range) {
          position = range[0];
          video.currentTime = position;
        }
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
      const paused = action === "seek" ? video.paused : action === "pause";
      const command = "host" in room.state ? { action: "sync", position, paused } : { action, delta };
      void changePlayback({ ...command, source: sourceKey(playback.source) });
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
  if (desktop) {
    void connectAccount(false).then(() => {
      if (!user) void openDialog(true);
    });
  } else {
    void loadWebAccount().then(() => {
      if (!user) void openDialog(true);
    });
  }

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
