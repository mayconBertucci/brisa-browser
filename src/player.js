"use strict";

const get = id => document.getElementById(id);
const video = get("video");
const sourceForm = get("source-form");
const address = get("source-url");
const contentType = get("source-mode");
const inputStatus = get("input-status");
const playbackStatus = get("playback-status");
const trackSelect = get("audio-track");
const audioLabel = get("audio-label");
const subtitleSelect = get("subtitle-track");
const subtitleLabel = get("subtitle-label");
const quality = get("quality");
const qualityLabel = get("quality-label");
const resolution = get("current-resolution");
const retryButton = get("retry");
const stopButton = get("stop");
const items = get("items");
const search = get("search");
const emptyList = get("empty-list");
const tabs = [...document.querySelectorAll(".library-filters [data-mode]")];
const libraryTabs = [...document.querySelectorAll(".library-views [data-library]")];
const region = get("region");
const genre = get("genre");
let catalogLoaded = false;

const LIST_BYTES = 1024 * 1024;
const SOURCE_LIMIT = 500;
const RETRY_DELAY = [1500, 3500, 7000];
const sources = new Map();
let catalog = [];
let libraryView = "catalog";
let filterMode = "all";
let session = null;
let loadTicket = 0;

function makeSource(raw, base) {
  if (!raw || raw.length > 8192 || /[\u0000-\u0020\u007f]/u.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "https:" || url.username || url.password || url.origin === location.origin) return null;
    const host = url.hostname.replace(/\.$/u, "");
    if (/^(?:localhost|.*\.(?:localhost|local|internal)|brisa\.invalid)$/iu.test(host)) return null;
    const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/u.exec(host);
    if (ipv4) {
      const first = Number(ipv4[1]);
      const second = Number(ipv4[2]);
      if ([0, 10, 127].includes(first) || first === 169 && second === 254 || first === 192 && second === 168
          || first === 172 && second >= 16 && second <= 31 || first === 100 && second >= 64 && second <= 127) return null;
    }
    if (/^\[(?:::|f[cd]|fe[89ab])/iu.test(host)) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

const HISTORY_KEY = "brisa-play-progress-v1";
const HISTORY_LIMIT = 24;
let viewing = new Map();
let reopenFile = null;
try {
  const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
  if (Array.isArray(saved)) {
    viewing = new Map(saved.slice(0, HISTORY_LIMIT).flatMap(item => {
      if (!item || typeof item.key !== "string" || typeof item.title !== "string"
          || !Number.isFinite(item.position) || item.position < 3 || !Number.isFinite(item.updated)
          || (!item.local && !makeSource(item.url))) return [];
      return [[item.key, item]];
    }));
  }
} catch {}

function persistViewing() {
  viewing = new Map([...viewing].sort((a,b) => b[1].updated - a[1].updated).slice(0, HISTORY_LIMIT));
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify([...viewing.values()])); } catch {}
}

function historyKey(entry) {
  if (entry.mode !== "vod") return null;
  if (entry.local) return entry.fileKey;
  const url = makeSource(entry.url);
  // A URL with query parameters can be signed or contain personal credentials.
  return url && !url.search ? url.href : null;
}

function rememberPosition(state, force = false) {
  if (!state?.historyKey || state.restoring) return;
  const position = video.currentTime;
  const duration = video.duration;
  if (!Number.isFinite(duration) || !Number.isFinite(position)) return;
  const now = Date.now();
  if (!force && now - (state.savedAt ?? 0) < 4000) return;
  state.savedAt = now;
  const key = state.historyKey;
  if (video.ended || duration - position < Math.min(20, duration * .04)) {
    if (viewing.delete(key)) persistViewing();
    return;
  }
  if (position < 3) return;
  const { entry } = state;
  viewing.set(key, { key, title: entry.title, position, duration, updated: now, local: !!entry.local,
    ...(entry.local ? {} : { url: entry.url, hls: entry.hls }) });
  persistViewing();
}

function formatTime(seconds) {
  const i = Math.floor(seconds);
  return [Math.floor(i / 60), String(i % 60).padStart(2, "0")].join(":");
}

function renderResume() {
  const area = get("resume-shelf");
  area.replaceChildren();
  area.hidden = libraryView !== "catalog" || Boolean(session || search.value.trim() || region.value || genre.value
    || filterMode === "live" || !viewing.size);
  if (area.hidden) return;
  const entries = [...viewing.values()].map(item => ({ ...item, mode: "vod",
    note: `Retomar em ${formatTime(item.position)}`, mark: "▶" }));
  area.append(makeShelf("Continuar assistindo", entries, true, item => {
    if (item.local) {
      reopenFile = item;
      get("video-file").click();
      return;
    }
    const url = makeSource(item.url);
    if (url) start(remoteEntry(url, "vod", item.title, item.hls), item.position);
  }, item => {
    viewing.delete(item.key);
    persistViewing();
    renderResume();
    (area.querySelector(".catalog-entry") ?? libraryTabs[0]).focus();
  }));
}

function remoteEntry(url, mode, name, hls = /\.m3u8?$/iu.test(url.pathname)) {
  return {
    key: `${mode} ${url.href}`,
    url: url.href,
    mode,
    hls,
    title: name || url.hostname,
  };
}

function parsePlaylist(text, base, mode) {
  const lines = text.split(/\r?\n/u);
  if (lines.some(line => line.trimStart().startsWith("#EXT-X-"))) {
    return base ? [remoteEntry(base, mode, "", true)] : [];
  }

  const entries = [];
  let title = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const metadata = line.slice(8, 8200);
      title = /^(?:[^",]|"[^"]*")*,(.*)$/u.exec(metadata)?.[1].trim().slice(0, 200) ?? "";
      continue;
    }
    if (line.startsWith("#")) continue;
    const url = makeSource(line, base);
    if (url) entries.push(remoteEntry(url, mode, title));
    title = "";
    if (entries.length >= SOURCE_LIMIT) break;
  }
  return entries;
}

function feedback(message, error = false) {
  inputStatus.hidden = !message;
  inputStatus.textContent = message;
  inputStatus.dataset.error = String(error);
}

function status(message, error = false) {
  playbackStatus.textContent = message;
  playbackStatus.dataset.error = String(error);
}

function setMode(mode) {
  filterMode = mode;
  if (mode !== "all") contentType.value = mode;
  tabs.forEach(tab => tab.setAttribute("aria-pressed", String(tab.dataset.mode === mode)));
  renderList();
}

function showLibrary(view) {
  if (libraryView !== view) search.value = "";
  libraryView = view;
  libraryTabs.forEach(tab => tab.setAttribute("aria-pressed", String(tab.dataset.library === view)));
  renderList();
}

function addEntries(entries) {
  let added = 0;
  for (const entry of entries) {
    if (sources.has(entry.key)) continue;
    if (sources.size >= SOURCE_LIMIT) break;
    sources.set(entry.key, entry);
    added++;
  }
  return added;
}

function makeButton(label) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  return button;
}

const shelves = new Map([
  ["live:Brasil", "Ao vivo no Brasil"],
  ["live:Espanha", "Ao vivo na Espanha"],
  ["vod:Brasil", "Sob demanda no Brasil"],
  ["vod:Espanha", "Sob demanda na Espanha"],
  ["vod:Internacional", "Serviços de streaming"],
  ["vod:Amostras", "Amostras para assistir aqui"],
  ["live:", "Canais ao vivo"],
  ["vod:", "Vídeos sob demanda"],
]);
const tones = new Map([
  ["Brasil:TV", "green"], ["Espanha:TV", "red"], ["Esportes", "gold"],
  ["Programação pública", "blue"], ["Filmes e séries", "lilac"],
]);

function searchKey(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

function makeCard(entry, builtIn, selectEntry, removeEntry) {
  const tile = document.createElement("li");
  const isSite = entry.kind === "site";
  const card = isSite ? document.createElement("a") : makeButton("");
  card.className = "catalog-entry";
  if (session?.entry === entry) card.setAttribute("aria-current", "true");
  if (isSite) {
    card.href = entry.url;
    card.target = "_blank";
    card.rel = "noopener noreferrer";
  } else {
    card.addEventListener("click", () => {
      if (selectEntry) selectEntry(entry);
      else start(entry);
      if (get("screen").hidden) return;
      get("screen").scrollIntoView({ block: "nearest" });
      stopButton.focus({ preventScroll: true });
    });
  }

  const art = document.createElement("span");
  art.className = "card-art";
  art.dataset.tone = tones.get(`${entry.region}:${entry.genre}`) ?? tones.get(entry.genre) ?? "green";
  art.setAttribute("aria-hidden", "true");
  art.textContent = entry.mark ?? (entry.mode === "live" ? "Ao vivo" : "▶");
  const copy = document.createElement("span");
  copy.className = "card-copy";
  const title = document.createElement("strong");
  title.textContent = entry.title;
  copy.append(title);
  if (entry.note) {
    const note = document.createElement("small");
    note.textContent = entry.note;
    copy.append(note);
  }
  const action = document.createElement("span");
  action.className = "card-action";
  action.textContent = isSite ? "Abrir site oficial ↗" : "Reproduzir";
  copy.append(action);
  card.append(art, copy);
  tile.append(card);

  if (!builtIn || removeEntry) {
    const remove = makeButton("×");
    remove.dataset.remove = "";
    remove.setAttribute("aria-label", `Remover ${entry.title}`);
    remove.addEventListener("click", () => {
      if (removeEntry) { removeEntry(entry); return; }
      if (session?.entry === entry) stop();
      sources.delete(entry.key);
      if (entry.local) URL.revokeObjectURL(entry.url);
      renderList();
      (items.querySelector(".catalog-entry") ?? libraryTabs[1]).focus();
    });
    tile.append(remove);
  }
  return tile;
}

function makeShelf(label, entries, builtIn, selectEntry, removeEntry) {
  const section = document.createElement("section");
  section.className = "shelf";
  section.setAttribute("aria-label", label);
  const header = document.createElement("header");
  const heading = document.createElement("h2");
  heading.textContent = label;
  const track = document.createElement("ul");
  track.className = "shelf-track";
  track.append(...entries.map(entry => makeCard(entry, builtIn, selectEntry, removeEntry)));
  header.append(heading);
  if (entries.length > 1) {
    const controls = document.createElement("div");
    controls.className = "shelf-controls";
    const previous = makeButton("←");
    const next = makeButton("→");
    previous.setAttribute("aria-label", `Voltar em ${label}`);
    next.setAttribute("aria-label", `Avançar em ${label}`);
    previous.addEventListener("click", () => track.scrollBy({ left: -track.clientWidth * .83 }));
    next.addEventListener("click", () => track.scrollBy({ left: track.clientWidth * .83 }));
    controls.append(previous, next);
    const update = () => {
      const room = track.scrollWidth - track.clientWidth;
      controls.hidden = room < 2;
      previous.disabled = track.scrollLeft < 2;
      next.disabled = track.scrollLeft >= room - 2;
    };
    shelfObserver.observe(track);
    track.addEventListener("scroll", update, { passive: true });
    track.updateControls = update;
    header.append(controls);
  }
  section.append(header, track);
  return section;
}

const shelfObserver = new ResizeObserver(changes => changes.forEach(change => change.target.updateControls?.()));

function renderList() {
  const builtIn = libraryView === "catalog";
  const term = searchKey(search.value.trim());
  region.closest("label").hidden = !builtIn;
  genre.closest("label").hidden = !builtIn;
  get("featured").hidden = !builtIn || !get("feature-link").hasAttribute("href") || Boolean(
    term || region.value || genre.value || filterMode !== "all" || session);
  const available = (builtIn ? catalog : [...sources.values()]).filter(entry =>
    (filterMode === "all" || entry.mode === filterMode)
    && (!builtIn || (!region.value || entry.region === region.value) && (!genre.value || entry.genre === genre.value))
    && (!term || searchKey([entry.title, entry.note, entry.genre, entry.region].join(" ")).includes(term)));
  emptyList.hidden = available.length > 0;
  emptyList.textContent = !catalogLoaded && builtIn ? "Carregando catálogo…"
    : term || builtIn ? "Nenhum item encontrado. Tente mudar a busca ou os filtros."
    : "Importe uma lista M3U, abra um vídeo local ou adicione um link.";
  get("catalog-results").textContent = available.length === 1 ? "1 resultado" : `${available.length} resultados`;

  const groups = new Map();
  for (const entry of available) {
    const key = `${entry.mode}:${entry.region ?? ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  shelfObserver.disconnect();
  renderResume();
  items.replaceChildren(...[...shelves].flatMap(([key, label]) =>
    groups.has(key) ? [makeShelf(label, groups.get(key), builtIn)] : []));
}

function detach() {
  const old = session;
  rememberPosition(old, true);
  session = null;
  if (old) {
    old.events.abort();
    clearTimeout(old.stall);
    clearTimeout(old.retry);
    old.hls?.destroy();
    if (old.captionUrl) URL.revokeObjectURL(old.captionUrl);
    old.captionTrack?.remove();
  }
  video.pause();
  video.removeAttribute("src");
  video.load();
}

function stop() {
  detach();
  video.hidden = true;
  get("screen").hidden = true;
  get("playing-title").textContent = "Pronto para reproduzir";
  stopButton.hidden = true;
  retryButton.hidden = true;
  audioLabel.hidden = true;
  subtitleLabel.hidden = true;
  qualityLabel.hidden = true;
  resolution.hidden = true;
  get("open-subtitles").hidden = true;
  status("As fontes ficam nesta aba.");
  renderList();
}

function fail(state, message, transient) {
  if (session !== state || state.retry || state.failed) return;
  clearTimeout(state.stall);
  state.failed = true;
  state.hls?.stopLoad();
  video.pause();
  const currentTime = video.currentTime || state.position;
  state.position = state.entry.mode === "vod" ? currentTime : 0;
  const wait = transient && RETRY_DELAY[state.attempt];
  if (wait) {
    status(`Reconectando… tentativa ${state.attempt + 1} de ${RETRY_DELAY.length}.`);
    state.retry = setTimeout(() => {
      if (session === state) start(state.entry, state.position, state.attempt + 1, true, state.fromRoom);
    }, wait);
    return;
  }
  status(message, true);
  retryButton.hidden = false;
}

function armStall(state, delay) {
  clearTimeout(state.stall);
  state.stall = setTimeout(() => {
    if (session === state && state.hls && !state.hls.autoLevelEnabled) {
      state.hls.currentLevel = -1;
      quality.value = "-1";
      status("Ajustando a qualidade pela conexão…");
      armStall(state, 8000);
      return;
    }
    fail(state, "A fonte parou de enviar vídeo. Tente novamente ou escolha outra fonte.", !state.entry.local);
  }, delay);
}

function displayTracks(hls) {
  trackSelect.replaceChildren(...hls.audioTracks.map((track, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = (track.name || track.lang || `Faixa ${index + 1}`).slice(0, 80);
    return option;
  }));
  trackSelect.value = String(hls.audioTrack);
  audioLabel.hidden = hls.audioTracks.length < 2;
}

function option(value, label) {
  const element = document.createElement("option");
  element.value = String(value);
  element.textContent = label;
  return element;
}

function qualityName(height, width) {
  return width >= 3840 || height >= 2160 ? "4K" : `${height}p`;
}

function displayQuality(hls) {
  const levels = new Map();
  hls.levels.forEach((level, index) => {
    if (level.height) levels.set(level.height, index);
  });
  quality.replaceChildren(option(-1, "Automática"), ...[...levels].sort((a, b) => a[0] - b[0])
    .map(([height, index]) => option(index, qualityName(height, hls.levels[index].width))));
  quality.value = String(hls.autoLevelEnabled ? -1 : hls.currentLevel);
  qualityLabel.hidden = levels.size < 2;
}

function showResolution() {
  resolution.hidden = !video.videoHeight;
  resolution.textContent = video.videoHeight ? `Reproduzindo em ${qualityName(video.videoHeight, video.videoWidth)}` : "";
}

function textTracks(state) {
  return [...video.textTracks].filter(track => track !== state.captionTrack?.track
    && (track.kind === "subtitles" || track.kind === "captions"));
}

function displaySubtitles(state) {
  const tracks = state.hls ? state.hls.subtitleTracks : textTracks(state);
  const selected = subtitleSelect.value;
  subtitleSelect.replaceChildren(option(-1, "Desativadas"), ...tracks.map((track, index) =>
    option(index, (track.name || track.label || track.lang || track.language || `Faixa ${index + 1}`).slice(0, 80))));
  if (state.captionTrack) subtitleSelect.append(option("local", "Arquivo de legenda"));
  subtitleSelect.value = [...subtitleSelect.options].some(item => item.value === selected) ? selected : "-1";
  subtitleLabel.hidden = tracks.length === 0 && !state.captionTrack;
}

function chooseSubtitle(state) {
  const selection = subtitleSelect.value;
  if (state.hls) {
    state.hls.subtitleTrack = selection === "local" ? -1 : Number(selection);
    state.hls.subtitleDisplay = Number(selection) >= 0;
  } else {
    textTracks(state).forEach((track, index) => { track.mode = String(index) === selection ? "showing" : "disabled"; });
  }
  if (state.captionTrack) state.captionTrack.track.mode = selection === "local" ? "showing" : "disabled";
}

function addCaption(state, content) {
  state.captionTrack?.remove();
  if (state.captionUrl) URL.revokeObjectURL(state.captionUrl);
  const track = document.createElement("track");
  track.kind = "subtitles";
  track.label = "Arquivo de legenda";
  track.srclang = "pt-BR";
  state.captionUrl = URL.createObjectURL(new Blob([content], { type: "text/vtt" }));
  state.captionTrack = track;
  track.src = state.captionUrl;
  video.append(track);
  displaySubtitles(state);
  subtitleSelect.value = "local";
  chooseSubtitle(state);
}

function start(entry, position, attempt = 0, autoplay = true, fromRoom = false) {
  detach();
  const key = fromRoom ? null : historyKey(entry);
  position ??= viewing.get(key)?.position ?? 0;
  const state = { entry, attempt, position, historyKey: key, restoring: position > 0, fromRoom, events: new AbortController(), lastTime: 0 };
  session = state;
  get("playing-title").textContent = entry.title;
  get("screen").hidden = false;
  video.hidden = false;
  retryButton.hidden = true;
  stopButton.hidden = false;
  audioLabel.hidden = true;
  subtitleLabel.hidden = true;
  subtitleSelect.replaceChildren();
  qualityLabel.hidden = true;
  resolution.hidden = true;
  get("open-subtitles").hidden = false;
  feedback("");
  status(attempt ? "Restabelecendo a reprodução…" : "Carregando o vídeo…");
  renderList();
  const on = (event, callback) => video.addEventListener(event, callback, { signal: state.events.signal });

  on("loadedmetadata", () => {
    if (entry.mode === "vod" && position > 0) {
      video.currentTime = Math.min(position, Number.isFinite(video.duration) ? video.duration : position);
    }
    state.restoring = false;
    showResolution();
    displaySubtitles(state);
    if (!state.hls && video.audioTracks?.length > 1) {
      trackSelect.replaceChildren(...Array.from(video.audioTracks, (track, index) =>
        option(index, (track.label || track.language || `Faixa ${index + 1}`).slice(0, 80))));
      trackSelect.value = String(Array.from(video.audioTracks).findIndex(track => track.enabled));
      audioLabel.hidden = false;
    }
  });
  on("resize", showResolution);
  on("playing", () => {
    if (state.failed) return;
    clearTimeout(state.stall);
    state.lastTime = video.currentTime;
    status(entry.mode === "live" ? "Ao vivo" : "Sob demanda");
  });
  on("timeupdate", () => {
    rememberPosition(state);
    if (!video.paused && video.currentTime - state.lastTime >= 15) state.attempt = 0;
  });
  on("waiting", () => {
    if (video.paused || state.failed) return;
    status("Carregando mais vídeo…");
    armStall(state, 14_000);
  });
  on("pause", () => {
    rememberPosition(state, true);
    clearTimeout(state.stall);
    if (!state.failed && !video.ended && video.currentTime > 0) status("Pausado");
  });
  on("ended", () => {
    rememberPosition(state, true);
    if (entry.mode === "live") fail(state, "O sinal ao vivo terminou ou foi interrompido.", true);
    else status("Vídeo concluído.");
  });
  on("error", () => {
    const code = video.error?.code;
    if (!code || code === MediaError.MEDIA_ERR_ABORTED) return;
    const compatible = code !== MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED && code !== MediaError.MEDIA_ERR_DECODE;
    fail(state, compatible ? "O vídeo perdeu a conexão." : "Não foi possível reproduzir este vídeo. Confira o formato e o acesso ao link.",
      compatible && !entry.local);
  });

  if (entry.hls && globalThis.Hls?.isSupported()) {
    const { Events, ErrorTypes } = Hls;
    const hls = new Hls({
      lowLatencyMode: false, maxBufferLength: 30, backBufferLength: 25,
      xhrSetup(_xhr, url) {
        if (!makeSource(url, entry.url)) throw new Error("Endereço de mídia não permitido.");
      },
    });
    state.hls = hls;
    hls.on(Events.AUDIO_TRACKS_UPDATED, () => {
      if (session !== state) return;
      if (!state.audioSelected) {
        const preferred = hls.audioTracks.findIndex(track => /^(?:pt(?:[-_]|$)|por$)/iu.test(track.lang ?? ""));
        if (preferred >= 0) hls.audioTrack = preferred;
        state.audioSelected = true;
      }
      displayTracks(hls);
    });
    hls.on(Events.AUDIO_TRACK_SWITCHING, () => { if (session === state) displayTracks(hls); });
    hls.on(Events.SUBTITLE_TRACKS_UPDATED, () => { if (session === state) displaySubtitles(state); });
    hls.on(Events.MANIFEST_PARSED, () => { if (session === state) displayQuality(hls); });
    hls.on(Events.ERROR, (_event, error) => {
      if (!error.fatal) return;
      const httpCode = error.response?.code;
      const accessDenied = [401, 403, 404].includes(httpCode);
      const message = accessDenied ? "A fonte recusou o acesso ou o link expirou. Confira o endereço com o fornecedor."
        : "A transmissão HLS está indisponível. Confira o link e se o servidor permite reprodução no navegador.";
      fail(state, message, error.type === ErrorTypes.NETWORK_ERROR && !accessDenied);
    });
    hls.loadSource(entry.url);
    hls.attachMedia(video);
  } else {
    video.src = entry.url;
  }
  if (entry.caption) addCaption(state, entry.caption);

  if (!autoplay) return;
  armStall(state, 18_000);
  video.play().catch(error => {
    if (session !== state || state.failed || error.name !== "NotAllowedError") return;
    clearTimeout(state.stall);
    status("Pressione Play para iniciar.");
  });
}

async function loadPlaylist(url) {
  const response = await fetch(url.href, { credentials: "omit", signal: AbortSignal.timeout(12_000) });
  const base = makeSource(response.url);
  if (!response.ok || !response.body || !base) throw new Error("Não foi possível abrir essa lista.");
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: parts.join("") + decoder.decode(), base };
      size += value.byteLength;
      if (size > LIST_BYTES) throw new Error("A lista precisa ter até 1 MiB.");
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function importEntries(entries, mode) {
  if (!entries.length) {
    feedback("Use uma lista M3U com links HTTPS. Para um vídeo HLS, cole o link da transmissão.", true);
    return;
  }
  const added = addEntries(entries);
  showLibrary("mine");
  setMode(mode);
  feedback(added ? `${added} ${added === 1 ? "fonte adicionada" : "fontes adicionadas"}. Escolha um item para assistir.`
    : "Essas fontes já estão na lista ou o limite de 500 itens foi atingido.");
}

sourceForm.addEventListener("submit", async event => {
  event.preventDefault();
  const ticket = ++loadTicket;
  const url = makeSource(address.value.trim());
  if (!url) {
    feedback("Use um link HTTPS válido, sem usuário e senha no endereço.", true);
    return;
  }
  const mode = contentType.value;
  if (/\.m3u$/iu.test(url.pathname)) {
    feedback("Carregando lista…");
    try {
      const { text, base } = await loadPlaylist(url);
      if (loadTicket === ticket) importEntries(parsePlaylist(text, base, mode), mode);
    } catch (error) {
      if (loadTicket === ticket) feedback(error instanceof TypeError
        ? "A lista não pôde ser lida do servidor. Tente importar o arquivo M3U."
        : error.message, true);
    }
    return;
  }
  feedback("");
  const candidate = remoteEntry(url, mode);
  addEntries([candidate]);
  showLibrary("mine");
  start(sources.get(candidate.key) ?? candidate);
});

const playlistFile = get("playlist-file");
get("open-playlist").addEventListener("click", () => playlistFile.click());
playlistFile.addEventListener("change", async () => {
  const [file] = playlistFile.files;
  playlistFile.value = "";
  if (!file) return;
  const ticket = ++loadTicket;
  const mode = contentType.value;
  if (file.size > LIST_BYTES) {
    feedback("A lista precisa ter até 1 MiB.", true);
    return;
  }
  try {
    const text = await file.text();
    if (ticket === loadTicket) importEntries(parsePlaylist(text, undefined, mode), mode);
  } catch {
    if (ticket === loadTicket) feedback("Não foi possível ler o arquivo M3U.", true);
  }
});

const videoFile = get("video-file");
get("open-video").addEventListener("click", () => { reopenFile = null; videoFile.click(); });
videoFile.addEventListener("cancel", () => { reopenFile = null; });
videoFile.addEventListener("change", () => {
  const [file] = videoFile.files;
  videoFile.value = "";
  if (!file) return;
  loadTicket++;
  const fileKey = JSON.stringify([file.name, file.size, file.lastModified]);
  const upcoming = reopenFile;
  reopenFile = null;
  if (upcoming && upcoming.key !== fileKey) {
    feedback("Selecione o mesmo arquivo para continuar de onde parou.", true);
    return;
  }
  if (sources.size >= SOURCE_LIMIT) {
    feedback("Remova um item da lista para abrir outro vídeo.", true);
    return;
  }
  feedback("");
  const url = URL.createObjectURL(file);
  const entry = { key: url, url, title: file.name.slice(0, 200) || "Vídeo local", mode: "vod", local: true, fileKey };
  addEntries([entry]);
  if (!upcoming) showLibrary("mine");
  start(entry);
});

const subtitlesFile = get("subtitles-file");
get("open-subtitles").addEventListener("click", () => subtitlesFile.click());
subtitlesFile.addEventListener("change", async () => {
  const [file] = subtitlesFile.files;
  subtitlesFile.value = "";
  const state = session;
  if (!file || !state) return;
  if (file.size > 512 * 1024) {
    feedback("Use uma legenda WebVTT de até 512 KiB.", true);
    return;
  }
  try {
    const text = (await file.text()).trimStart();
    if (session !== state) return;
    if (!/^WEBVTT(?:[ \t]|\r?\n)/u.test(text)) throw new Error("WebVTT inválido");
    state.entry.caption = text;
    addCaption(state, text);
    feedback("Legenda carregada.");
  } catch {
    if (session === state) feedback("Não foi possível ler a legenda. Escolha um arquivo WebVTT (.vtt).", true);
  }
});

tabs.forEach(tab => tab.addEventListener("click", () => setMode(tab.dataset.mode)));
libraryTabs.forEach(tab => tab.addEventListener("click", () => showLibrary(tab.dataset.library)));
region.addEventListener("change", renderList);
genre.addEventListener("change", renderList);
get("feature-live").addEventListener("click", () => setMode("live"));
search.addEventListener("input", renderList);
retryButton.addEventListener("click", () => {
  if (session) start(session.entry, session.position, 0, true, session.fromRoom);
});
stopButton.addEventListener("click", () => { stop(); get("source-picker").querySelector("summary").focus(); });
trackSelect.addEventListener("change", () => {
  const selected = Number(trackSelect.value);
  if (session?.hls) {
    session.audioSelected = true;
    session.hls.audioTrack = selected;
  } else if (video.audioTracks) {
    Array.from(video.audioTracks).forEach((track, index) => { track.enabled = index === selected; });
  }
});
subtitleSelect.addEventListener("change", () => { if (session) chooseSubtitle(session); });
quality.addEventListener("change", () => { if (session?.hls) session.hls.currentLevel = Number(quality.value); });

fetch("/player-catalog.json", { credentials: "omit" })
  .then(response => response.ok ? response.json() : [])
  .then(entries => {
    catalog = entries.flatMap(entry => {
      const url = makeSource(entry.url);
      if (!url) return [];
      return [entry.kind === "video" ? { ...remoteEntry(url, entry.mode, entry.title), ...entry } : entry];
    });
    const featured = catalog.find(entry => entry.title === "TV Brasil" && entry.mode === "live");
    if (featured?.kind === "site") get("feature-link").href = featured.url;
  })
  .catch(() => {})
  .finally(() => { catalogLoaded = true; renderList(); });

window.addEventListener("pagehide", () => rememberPosition(session, true));
