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
const playlistFilter = get("playlist-filter");
const addonCatalog = get("addon-catalog");
const addonDialog = get("addon-stream-dialog");
const themeToggle = get("group-by-theme");
const moreItems = get("more-items");
const playlists = new Map();
const PLAYLISTS_KEY = "brisa-play-playlists-v2";
const LEGACY_PLAYLISTS_KEY = "brisa-play-playlists-v1";
const LIBRARY_VIEW_KEY = "brisa-play-library-view-v1";
let activeImport = null;
let featured = null;
let catalogLoaded = false;

const LIST_BYTES = 16 * 1024 * 1024;
const ADDON_BYTES = 4 * 1024 * 1024;
const ADDON_TYPES = new Set(["tv", "channel", "movie", "series"]);
const SOURCE_LIMIT = 20_000;
const LIST_BATCH_SIZE = 84;
let listLimit = LIST_BATCH_SIZE;
let listFeed = null;
const PLAYLIST_LIMIT = 24;
const RETRY_DELAY = [1500, 3500, 7000];
const HLS_ACCESS_ERRORS = new Map([
  [401, "O servidor da transmissão exige autenticação (HTTP 401)."],
  [403, "O servidor da transmissão recusou o acesso (HTTP 403)."],
  [404, "O servidor da transmissão não encontrou este link (HTTP 404)."],
]);
const sources = new Map();
let catalog = [];
let libraryView = "catalog";
let filterMode = "all";
let session = null;
let loadTicket = 0;
let addonPlayback = null;
let addonSearchTimer = null;
let playlistDatabase;

function makeSource(raw, base) {
  if (typeof raw !== "string" || !raw || raw.length > 8192 || /[\u0000-\u0020\u007f]/u.test(raw)) return null;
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

function isAddonManifest(url) {
  return /\/manifest\.json$/iu.test(url.pathname);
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

try {
  const saved = JSON.parse(localStorage.getItem(PLAYLISTS_KEY) ?? localStorage.getItem(LEGACY_PLAYLISTS_KEY) ?? "[]");
  if (Array.isArray(saved)) {
    for (const entry of saved.slice(0, PLAYLIST_LIMIT)) {
      if (typeof entry?.title !== "string") continue;
      const title = entry.title.slice(0, 100);
      if (entry.local === true && typeof entry.key === "string" && entry.key.startsWith("file:")
          && entry.key.length <= 512 && ["live", "vod"].includes(entry.mode)) {
        playlists.set(entry.key, { key: entry.key, title, mode: entry.mode, local: true });
        continue;
      }
      const url = makeSource(entry?.url);
      if (url) {
        const mode = isAddonManifest(url) ? "all" : entry.mode;
        if (!["live", "vod"].includes(mode) && !isAddonManifest(url)) continue;
        const key = `${mode} ${url.href}`;
        playlists.set(key, { key, url: url.href, mode, title, catalog: entry.catalog });
      }
    }
  }
} catch {}

function updatePlaylistOptions(selected = playlistFilter.value) {
  playlistFilter.replaceChildren(option("", "Todas as listas"),
    ...[...playlists.values()].map(list => option(list.key, list.title)));
  if (playlists.has(selected)) playlistFilter.value = selected;
}

function savePlaylists() {
  try {
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify([...playlists.values()].map(({ key, title, url, mode, local, catalog }) =>
      local ? { key, title, mode, local } : { title, url, mode, catalog })));
    localStorage.removeItem(LEGACY_PLAYLISTS_KEY);
    return true;
  } catch { return false; }
}

function saveLibraryView() {
  try { localStorage.setItem(LIBRARY_VIEW_KEY, JSON.stringify({ view: libraryView, list: playlistFilter.value })); }
  catch {}
}

function storedPlaylistFile(action, key, text) {
  playlistDatabase ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("brisa-play-playlist-files", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("O armazenamento de listas está ocupado."));
  }).catch(error => { playlistDatabase = null; throw error; });
  return playlistDatabase.then(database => new Promise((resolve, reject) => {
    const transaction = database.transaction("files", action === "get" ? "readonly" : "readwrite");
    const store = transaction.objectStore("files");
    const operation = action === "get" ? store.get(key) : action === "delete" ? store.delete(key) : store.put(text, key);
    transaction.oncomplete = () => resolve(operation.result);
    transaction.onabort = () => reject(transaction.error ?? Error("Não foi possível acessar a lista salva."));
  }));
}

async function openSavedPlaylist(list, refresh = false) {
  if (!list || (list.loaded && !refresh)) return;
  const url = makeSource(list.url);
  if (url) {
    void importRemote(url, list.mode, list, undefined, 0, list.addon?.query);
    return;
  }
  const ticket = ++loadTicket;
  activeImport?.abort();
  feedback("Carregando lista salva…");
  try {
    const text = await storedPlaylistFile("get", list.key);
    if (loadTicket !== ticket) return;
    if (typeof text !== "string") throw Error("O arquivo salvo não está disponível neste perfil.");
    importEntries(parsePlaylist(text, undefined, list.mode), list);
  } catch (error) {
    if (loadTicket === ticket) feedback(error.message || "Não foi possível abrir a lista salva.", true);
  }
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
  const seen = new Set();
  let title = "";
  let group = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const metadata = line.slice(8, 8200);
      title = /^(?:[^",]|"[^"]*")*,(.*)$/u.exec(metadata)?.[1].trim().slice(0, 200) ?? "";
      group = /(?:^|\s)group-title="([^"]{1,160})"/iu.exec(metadata)?.[1].trim() ?? "";
      continue;
    }
    if (line.startsWith("#EXTGRP:")) {
      group = line.slice(8, 168).trim();
      continue;
    }
    if (line.startsWith("#")) continue;
    const url = makeSource(line, base);
    if (url && !seen.has(url.href)) {
      seen.add(url.href);
      const entry = remoteEntry(url, mode, title, !/\.(mp4|webm|mov|ogv)$/iu.test(url.pathname));
      entry.group = group;
      entry.note = group;
      entries.push(entry);
    }
    title = "";
    group = "";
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
  renderList(true);
}

function showLibrary(view) {
  const changed = libraryView !== view;
  if (changed) search.value = "";
  libraryView = view;
  libraryTabs.forEach(tab => tab.setAttribute("aria-pressed", String(tab.dataset.library === view)));
  saveLibraryView();
  renderList(changed);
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

const tones = new Map([
  ["Brasil:TV", "green"], ["Espanha:TV", "red"], ["Esportes", "gold"],
  ["Programação pública", "blue"], ["Filmes e séries", "lilac"], ["Documentários", "gold"],
]);

function searchKey(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

function addonQuery() {
  return search.value.trim().slice(0, 120).replace(/\p{Surrogate}/gu, "\uFFFD");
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
      if (entry.addon) { void openAddonEntry(entry); return; }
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
  action.textContent = isSite ? "Abrir site oficial ↗" : entry.addon ? "Ver fontes" : "Reproduzir";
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

function makeShelf(label, entries, builtIn, selectEntry, removeEntry, horizontal = false) {
  const section = document.createElement("section");
  section.className = "shelf";
  section.setAttribute("aria-label", label);
  const header = document.createElement("header");
  const heading = document.createElement("h2");
  heading.textContent = label;
  const track = document.createElement("ul");
  track.className = horizontal ? "shelf-track" : "shelf-grid";
  track.append(...entries.map(entry => makeCard(entry, builtIn, selectEntry, removeEntry)));
  header.append(heading);
  if (horizontal && entries.length > 1) {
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

function nextAddonPage() {
  const list = playlists.get(playlistFilter.value);
  return libraryView === "mine" && list?.addon?.next && addonQuery() === list.addon.query ? list : null;
}

function appendListBatch(limit = LIST_BATCH_SIZE) {
  if (!listFeed) return;
  const { grid, available, builtIn } = listFeed;
  const start = grid.childElementCount;
  if (start >= available.length) {
    const list = nextAddonPage();
    const url = makeSource(list?.url);
    if (url && !activeImport) {
      void importRemote(url, list.mode, list, list.addon.index, list.addon.next, list.addon.query);
    }
    return;
  }
  const cards = [];
  for (const entry of available.slice(start, start + limit)) {
    cards.push(makeCard(entry, builtIn));
  }
  const batch = document.createDocumentFragment();
  for (const card of cards) batch.append(card);
  grid.append(batch);
  listLimit = Math.max(LIST_BATCH_SIZE, grid.childElementCount);
  const hasMore = grid.childElementCount < available.length || Boolean(nextAddonPage());
  if (document.activeElement === moreItems) cards[0]?.querySelector(".catalog-entry")?.focus();
  moreItems.hidden = !hasMore;
}

if ("IntersectionObserver" in window) {
  new IntersectionObserver(changes => {
    if (!moreItems.hidden && changes.at(-1)?.isIntersecting) appendListBatch();
  }, { rootMargin: "0px 0px 240px" }).observe(moreItems);
}
moreItems.addEventListener("click", () => appendListBatch());

function renderList(reset = false) {
  if (reset) listLimit = LIST_BATCH_SIZE;
  const builtIn = libraryView !== "mine";
  const serviceView = libraryView === "services";
  const byTheme = libraryView === "catalog" && themeToggle.getAttribute("aria-pressed") === "true";
  const chosen = playlists.get(playlistFilter.value);
  const term = searchKey(search.value.trim());
  const remotelySearched = !builtIn && chosen?.addon?.query === addonQuery();
  region.closest("label").hidden = !builtIn;
  genre.closest("label").hidden = !builtIn;
  themeToggle.hidden = libraryView !== "catalog";
  playlistFilter.closest("label").hidden = builtIn || !playlists.size;
  get("source-tools").hidden = builtIn || !chosen;
  get("refresh-list").hidden = !chosen?.url && !chosen?.local;
  get("addon-catalog-label").hidden = !chosen?.addon;
  if (chosen?.addon && addonCatalog.catalogs !== chosen.addon.catalogs) {
    addonCatalog.replaceChildren(...chosen.addon.catalogs.map((entry, index) => option(index, entry.title)));
    addonCatalog.catalogs = chosen.addon.catalogs;
  }
  if (chosen?.addon) addonCatalog.value = String(chosen.addon.index);
  get("featured").hidden = !featured || libraryView !== "catalog" || Boolean(
    term || region.value || genre.value || filterMode !== "all" || session);
  const library = builtIn ? catalog.filter(entry => (entry.kind === "site") === serviceView) : sources.values();
  const available = [];
  for (const entry of library) {
    if (filterMode !== "all" && entry.mode !== filterMode) continue;
    if (builtIn && (region.value && entry.region !== region.value || genre.value && entry.genre !== genre.value)) continue;
    if (!builtIn && chosen && !entry.playlists?.has(chosen.key)) continue;
    if (term && !remotelySearched && !entry.searchIndex?.includes(term)) {
      entry.searchIndex ??= searchKey([entry.title, entry.note, entry.genre, entry.region, entry.group].join(" "));
      if (!entry.searchIndex.includes(term)) continue;
    }
    available.push(entry);
  }
  emptyList.hidden = available.length > 0;
  emptyList.textContent = !catalogLoaded && builtIn ? "Carregando catálogo…"
    : term || builtIn ? "Nenhum item encontrado. Tente mudar a busca ou os filtros."
    : chosen?.url ? "Carregue esta lista para ver os canais disponíveis."
    : "Importe uma lista M3U, adicione um complemento ou abra um vídeo.";
  get("catalog-results").textContent = available.length === 1 ? "1 resultado" : `${available.length} resultados`;
  shelfObserver.disconnect();
  renderResume();
  listFeed = null;
  moreItems.hidden = true;
  items.replaceChildren();
  if (!available.length) return;
  if (byTheme) {
    const groups = new Map();
    for (const entry of available) {
      const label = entry.genre || "Outros";
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(entry);
    }
    for (const [label, entries] of groups) {
      items.append(makeShelf(label, entries, true, undefined, undefined, true));
    }
    return;
  }
  const grid = document.createElement("ul");
  grid.className = "shelf-grid";
  items.append(grid);
  listFeed = { grid, available, builtIn };
  appendListBatch(listLimit);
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
    old.transport?.destroy();
    if (old.captionUrl) URL.revokeObjectURL(old.captionUrl);
    old.captionTrack?.remove();
  }
  video.pause();
  video.removeAttribute("src");
  video.load();
}

function stop() {
  if (fullscreenElement()) void toggleFullscreen();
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
  window.dispatchEvent(new Event("brisa-play-stop"));
  renderList();
}

function fail(state, message, transient) {
  if (session !== state || state.retry || state.failed) return;
  clearTimeout(state.stall);
  state.failed = true;
  state.hls?.stopLoad();
  state.transport?.unload();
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
  retryButton.textContent = state.entry.reloadAddonSource ? "Buscar fonte novamente" : "Tentar novamente";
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

function beginPlayback(state) {
  armStall(state, 18_000);
  video.play().catch(error => {
    if (session !== state || state.failed || error.name !== "NotAllowedError") return;
    clearTimeout(state.stall);
    status("Pressione Play para iniciar.");
  });
}

function start(entry, position, attempt = 0, autoplay = true, fromRoom = false) {
  detach();
  const key = fromRoom ? null : historyKey(entry);
  position ??= viewing.get(key)?.position ?? 0;
  const state = { entry, attempt, position, historyKey: key, restoring: position > 0, fromRoom, events: new AbortController(), lastTime: 0 };
  session = state;
  get("playing-title").textContent = entry.title;
  const credit = get("playing-credit");
  credit.textContent = entry.note ?? "";
  credit.hidden = !entry.note;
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
  if (!fromRoom) window.dispatchEvent(new CustomEvent("brisa-play-local-source", { detail: entry.url }));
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
    if (entry.local && code === MediaError.MEDIA_ERR_DECODE) {
      fail(state, "O Brisa não conseguiu decodificar este arquivo de vídeo.", false);
      return;
    }
    const compatible = code !== MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED && code !== MediaError.MEDIA_ERR_DECODE;
    fail(state, compatible ? "O vídeo perdeu a conexão." : "Não foi possível reproduzir este vídeo. Confira o formato e o acesso ao link.",
      compatible && !entry.local);
  });

  if (entry.transport) {
    void startNativeTransport(state, autoplay);
    return;
  }
  if (entry.hls && globalThis.Hls?.isSupported()) {
    const { Events, ErrorTypes } = Hls;
    const hls = new Hls({
      lowLatencyMode: false,
      maxBufferLength: entry.mode === "live" ? 45 : 30,
      liveSyncDurationCount: 4,
      backBufferLength: 25,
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
      if (!error.fatal || session !== state) return;
      if (error.type === ErrorTypes.MEDIA_ERROR && !state.mediaRecovered) {
        state.mediaRecovered = true;
        status("Restabelecendo o áudio e o vídeo…");
        hls.recoverMediaError();
        armStall(state, 14_000);
        return;
      }
      const accessError = HLS_ACCESS_ERRORS.get(error.response?.code);
      fail(state, accessError ?? "A transmissão HLS está indisponível. Confira o link e se o servidor permite reprodução no navegador.",
        error.type === ErrorTypes.NETWORK_ERROR && !accessError);
    });
    hls.loadSource(entry.url);
    hls.attachMedia(video);
  } else {
    video.src = entry.url;
  }
  if (entry.caption) addCaption(state, entry.caption);

  if (autoplay) beginPlayback(state);
}

function transportBridge() {
  return globalThis.chrome?.webview ?? globalThis.webkit?.messageHandlers?.brisaTransport;
}

let transportLibrary;
function loadTransportLibrary() {
  transportLibrary ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/mpegts.js";
    script.onload = () => resolve(globalThis.mpegts);
    script.onerror = () => { script.remove(); transportLibrary = null; reject(Error("Leitor MPEG-TS indisponível.")); };
    document.head.append(script);
  });
  return transportLibrary;
}

async function startNativeTransport(state, autoplay) {
  try {
    const mpegts = await loadTransportLibrary();
    if (session !== state) return;
    if (!mpegts?.getFeatureList().mseLivePlayback) throw Error("Leitor MPEG-TS indisponível.");
    const bridge = transportBridge();
    const { LoaderStatus, LoaderErrors } = mpegts;

    class TransportLoader extends mpegts.BaseLoader {
      constructor() {
        super("brisa-media");
        this._needStash = true;
      }

      open(source) {
        const request = new AbortController();
        const id = crypto.getRandomValues(new Uint32Array(1))[0];
        this.request = request;
        this.id = id;
        this._status = LoaderStatus.kConnecting;
        bridge.postMessage({ brisaTransport: "open", id, url: source.url });
        void this.receive(id, request.signal);
      }

      async receive(id, signal) {
        let received = 0;
        try {
          while (!signal.aborted) {
            const response = await fetch(`/player-transport?id=${id}`, { credentials: "omit", cache: "no-store", signal });
            if (response.status === 204) {
              await new Promise(resolve => setTimeout(resolve, 45));
              continue;
            }
            if (!response.ok) {
              this._status = LoaderStatus.kError;
              this._onError?.(LoaderErrors.HTTP_STATUS_CODE_INVALID, { code: response.status, msg: "Sinal indisponível" });
              return;
            }
            const chunk = await response.arrayBuffer();
            if (signal.aborted) return;
            this._status = LoaderStatus.kBuffering;
            this._onDataArrival?.(chunk, received, received + chunk.byteLength);
            received += chunk.byteLength;
          }
        } catch {
          if (!signal.aborted) {
            this._status = LoaderStatus.kError;
            this._onError?.(LoaderErrors.EXCEPTION, { code: -1, msg: "Conexão interrompida" });
          }
        }
      }

      abort() {
        if (!this.request) return;
        this.request.abort();
        this.request = null;
        bridge.postMessage({ brisaTransport: "close", id: this.id });
        this._status = LoaderStatus.kIdle;
      }

      destroy() { this.abort(); super.destroy(); }
    }

    const player = mpegts.createPlayer({ type: "mpegts", isLive: true, url: state.entry.url }, {
      customLoader: TransportLoader, enableWorker: false, stashInitialSize: 256 * 1024, autoCleanupSourceBuffer: true,
    });
    state.transport = player;
    player.on(mpegts.Events.ERROR, (type, _detail, info) => {
      const code = info?.code;
      const unavailable = code === 422 ? "A fonte HTTP precisa apontar para um endereço IPv4 público."
        : HLS_ACCESS_ERRORS.get(code);
      const unsupported = code === 415 || type === mpegts.ErrorTypes.MEDIA_ERROR;
      const message = unavailable ?? (unsupported ? "A fonte HTTP não entregou vídeo MPEG-TS compatível."
        : "A conexão com o sinal HTTP caiu.");
      fail(state, message, !unavailable && !unsupported);
    });
    player.attachMediaElement(video);
    player.load();
    if (autoplay) beginPlayback(state);
  } catch {
    fail(state, "Não foi possível iniciar o leitor de vídeo MPEG-TS.", false);
  }
}

async function loadPlaylist(url, signal, addon = false) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const maxBytes = addon ? ADDON_BYTES : LIST_BYTES;
  const sizeError = addon ? "A resposta do complemento precisa ter até 4 MiB." : "A lista precisa ter até 16 MiB.";
  const response = await fetch(url.href, { credentials: "omit", signal,
    ...(addon ? { cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" } : {}) });
  const base = makeSource(response.url);
  if (!response.ok || !response.body || !base) throw new Error(addon ? "O complemento não respondeu." : "Não foi possível abrir essa lista.");
  if (Number(response.headers.get("content-length")) > maxBytes) throw new Error(sizeError);
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: parts.join("") + decoder.decode(), base };
      size += value.byteLength;
      if (size > maxBytes) throw new Error(sizeError);
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function addonText(value, limit = 160) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function addonId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    && !/[\u0000-\u001f\u007f\p{Surrogate}]/u.test(value);
}

function addonResource(manifest, resource, type, id, extra = "") {
  const url = new URL(`${resource}/${type}/${encodeURIComponent(id)}${extra ? "/" + extra : ""}.json`, manifest);
  url.search = manifest.search;
  return url;
}

async function loadAddonJson(url, signal) {
  const { text } = await loadPlaylist(url, signal, true);
  try { return JSON.parse(text); }
  catch { throw new Error("O complemento retornou um JSON inválido."); }
}

async function loadAddonCatalog(manifestUrl, signal, saved, index, offset, query) {
  let title = saved?.title;
  let catalogs = saved?.addon?.catalogs;
  if (!catalogs || index === undefined) {
    const manifest = await loadAddonJson(manifestUrl, signal);
    title = addonText(manifest?.name, 100);
    const resources = Array.isArray(manifest?.resources) ? manifest.resources : [];
    if (!title || !resources.some(resource => resource === "catalog" || resource?.name === "catalog")) {
      throw new Error("Este manifesto não oferece um catálogo para navegar.");
    }
    catalogs = (Array.isArray(manifest.catalogs) ? manifest.catalogs : []).slice(0, 64).flatMap(entry => {
      if (!ADDON_TYPES.has(entry?.type) || !addonId(entry.id)) return [];
      const filters = Array.isArray(entry.extra) ? entry.extra : [];
      if (filters.some(filter => filter?.isRequired)) return [];
      return [{ type: entry.type, id: entry.id, title: addonText(entry.name) || entry.id,
        searchable: filters.some(filter => filter?.name === "search"),
        paged: filters.some(filter => filter?.name === "skip") }];
    });
    const previouslySelected = saved?.addon?.catalogs[saved.addon.index] ?? saved?.catalog;
    index = catalogs.findIndex(entry => entry.type === previouslySelected?.type && entry.id === previouslySelected.id);
    if (index < 0) index = Math.max(0, catalogs.findIndex(entry => entry.searchable));
  }
  const category = catalogs[index];
  if (!category) throw new Error("O complemento não oferece um catálogo compatível.");
  const extra = [];
  if (query && category.searchable) extra.push("search=" + encodeURIComponent(query));
  if (offset) extra.push("skip=" + offset);
  const url = addonResource(manifestUrl, "catalog", category.type, category.id, extra.join("&"));
  const result = await loadAddonJson(url, signal);
  const titles = Array.isArray(result?.metas) ? result.metas : [];
  const seen = new Set();
  const entries = [];
  for (const item of titles) {
    const name = addonText(item?.name);
    const type = item?.type ?? category.type;
    if (!name || !ADDON_TYPES.has(type) || !addonId(item.id)) continue;
    const key = JSON.stringify([manifestUrl.href, type, item.id]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mode = ["tv", "channel"].includes(type) ? "live" : "vod";
    entries.push({ key, title: name, mode, note: category.title, addon: { manifestUrl, type, id: item.id } });
    if (entries.length >= SOURCE_LIMIT) break;
  }
  return { entries, list: { key: `all ${manifestUrl.href}`, title, mode: "all", url: manifestUrl.href,
    catalog: { type: category.type, id: category.id },
    addon: { catalogs, index, query, next: category.paged && entries.length ? offset + titles.length : null } } };
}

function addonSources(streams, entry) {
  if (!Array.isArray(streams)) return [];
  const seen = new Set();
  return streams.slice(0, 100).flatMap(stream => {
    const direct = typeof stream?.url === "string" ? stream.url : "";
    let url = makeSource(direct);
    let transport = false;
    if (!url && entry.mode === "live" && transportBridge() && /^http:\/\//iu.test(direct)) {
      url = makeSource(direct.replace(/^http:/iu, "https:"));
      if (!url || !/^\d+\.\d+\.\d+\.\d+$/u.test(url.hostname) || /\.m3u8?$/iu.test(url.pathname)) return [];
      url = new URL(direct);
      url.hash = "";
      transport = true;
    }
    if (!url || seen.has(url.href)) return [];
    seen.add(url.href);
    const hls = /\.m3u8?$/iu.test(url.pathname)
      || (entry.mode === "live" && !/\.(?:mp4|webm|mov|ogv)$/iu.test(url.pathname));
    const label = addonText(stream.name, 80) || addonText(stream.title, 80) || url.hostname;
    const name = transport ? `${label} · HTTP` : label;
    return [{ name, media: { ...remoteEntry(url, entry.mode, entry.title, hls && !transport), note: entry.note, transport } }];
  });
}

const addonEpisodes = get("addon-episodes");
const addonChoices = get("addon-stream-choices");
const addonStatus = get("addon-stream-status");

function playAddonSource(media) {
  addonDialog.close();
  start(media);
  get("screen").scrollIntoView({ block: "nearest" });
  stopButton.focus({ preventScroll: true });
}

function showAddonSources(entry) {
  addonPlayback?.abort();
  const request = new AbortController();
  addonPlayback = request;
  addonEpisodes.replaceChildren();
  addonChoices.replaceChildren();
  get("addon-stream-title").textContent = entry.title;
  if (!addonDialog.open) addonDialog.showModal();
  return request;
}

async function loadAddonStreams(entry, id, request, inline) {
  const { manifestUrl, type } = entry.addon;
  addonChoices.replaceChildren();
  addonStatus.textContent = "Buscando fontes de vídeo…";
  try {
    const streams = inline ?? (await loadAddonJson(addonResource(manifestUrl, "stream", type, id), request.signal))?.streams;
    if (request.signal.aborted) return;
    const choices = addonSources(streams, entry);
    if (!choices.length) {
      const insecure = Array.isArray(streams) && streams.some(stream => typeof stream?.url === "string" && /^http:\/\//iu.test(stream.url));
      addonStatus.textContent = insecure
        ? "O complemento oferece este sinal por HTTP. É preciso um link HTTPS para reproduzir no Brisa Play."
        : "Este item não oferece um link direto HTTPS para reprodução no Brisa Play.";
      return;
    }
    if (!inline) {
      const reload = () => loadAddonStreams(entry, id, showAddonSources(entry));
      for (const { media } of choices) media.reloadAddonSource = reload;
    }
    const usesHttp = choices.some(({ media }) => media.transport);
    if (choices.length === 1 && !usesHttp) { playAddonSource(choices[0].media); return; }
    const buttons = choices.map(({ name, media }) => {
      const button = makeButton(name);
      button.addEventListener("click", () => playAddonSource(media));
      return button;
    });
    addonChoices.replaceChildren(...buttons);
    if (buttons.length) buttons[0].focus();
    addonStatus.textContent = usesHttp ? "A fonte marcada como HTTP usa uma conexão sem criptografia." : "Escolha uma fonte.";
  } catch (error) {
    if (!request.signal.aborted) addonStatus.textContent = error.name === "TimeoutError"
      ? "A fonte demorou demais para responder." : "Não foi possível consultar as fontes deste item.";
  }
}

async function openAddonEntry(entry) {
  const request = showAddonSources(entry);
  const { manifestUrl, type, id } = entry.addon;
  if (type !== "series") { await loadAddonStreams(entry, id, request); return; }
  addonStatus.textContent = "Carregando episódios…";
  try {
    const { meta } = await loadAddonJson(addonResource(manifestUrl, "meta", type, id), request.signal);
    if (request.signal.aborted) return;
    const episodes = Array.isArray(meta?.videos) ? meta.videos.slice(0, 2000).filter(episode => addonId(episode?.id)) : [];
    if (!episodes.length) { await loadAddonStreams(entry, id, request); return; }
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Escolher episódio");
    select.append(...episodes.map((episode, index) => {
      const name = addonText(episode.title) || `Episódio ${episode.episode ?? index + 1}`;
      return option(index, Number.isInteger(episode.season) ? `T${episode.season} · ${name}` : name);
    }));
    const confirm = makeButton("Ver fontes");
    confirm.addEventListener("click", async () => {
      const episode = episodes[Number(select.value)];
      const title = `${entry.title} · ${select.selectedOptions[0].textContent}`;
      confirm.disabled = true;
      select.disabled = true;
      await loadAddonStreams({ ...entry, title }, episode.id, request, episode.streams);
      if (request.signal.aborted) return;
      confirm.disabled = false;
      select.disabled = false;
    });
    addonEpisodes.append(select, confirm);
    addonStatus.textContent = "Escolha um episódio.";
  } catch {
    if (!request.signal.aborted) addonStatus.textContent = "Não foi possível consultar os episódios.";
  }
}

addonDialog.addEventListener("close", () => {
  if (!addonDialog.open) addonPlayback?.abort();
});

function removePlaylistEntries(key, retain = new Set()) {
  for (const entry of sources.values()) {
    if (!entry.playlists?.has(key) || retain.has(entry.key)) continue;
    entry.playlists.delete(key);
    if (!entry.playlists.size && !entry.direct) sources.delete(entry.key);
  }
}

function importEntries(entries, list, append = false) {
  if (append) entries = entries.filter(entry => !sources.get(entry.key)?.playlists?.has(list.key));
  if (!entries.length && !list.addon?.query) {
    if (append) {
      list.addon.next = null;
      playlists.set(list.key, list);
      renderList();
      feedback("");
      return;
    }
    feedback("A lista está vazia ou não contém fontes HTTPS compatíveis.", true);
    return;
  }
  if (!playlists.has(list.key) && playlists.size >= PLAYLIST_LIMIT) {
    feedback("Remova uma lista antes de importar outra. Você pode instalar até 24 listas.", true);
    return;
  }
  if (!append) removePlaylistEntries(list.key, new Set(entries.map(entry => entry.key)));
  let count = 0;
  for (const entry of entries) {
    const record = sources.get(entry.key);
    if (!record && sources.size >= SOURCE_LIMIT) continue;
    if (record && !entry.addon) {
      record.playlists ??= new Set();
      record.playlists.add(list.key);
    } else {
      entry.playlists = new Set([list.key]);
      sources.set(entry.key, entry);
    }
    count++;
  }
  list.loaded = true;
  if (!count && append) list.addon.next = null;
  playlists.set(list.key, list);
  if (append) {
    listLimit += LIST_BATCH_SIZE;
    renderList();
    feedback("");
    return;
  }
  updatePlaylistOptions(list.key);
  showLibrary("mine");
  setMode(list.mode);
  if (!savePlaylists()) {
    feedback("A lista foi carregada, mas não pôde ser guardada neste perfil.", true);
    return;
  }
  const suffix = entries.length >= SOURCE_LIMIT || count < entries.length ? " Limite de 20.000 fontes atingido." : "";
  const label = list.addon ? (count === 1 ? "item no catálogo" : "itens no catálogo")
    : (count === 1 ? "fonte disponível" : "fontes disponíveis");
  feedback(`${count.toLocaleString("pt-BR")} ${label}.${suffix}`, count === 0);
}

async function importRemote(url, mode, saved, addonIndex, offset = 0, query = "") {
  const ticket = ++loadTicket;
  activeImport?.abort();
  const request = new AbortController();
  activeImport = request;
  const addon = isAddonManifest(url);
  feedback(addon ? "Carregando catálogo do complemento…" : "Carregando lista…");
  try {
    if (addon) {
      const { entries, list } = await loadAddonCatalog(url, request.signal, saved, addonIndex, offset, query);
      if (loadTicket === ticket) {
        if (!entries.length && !offset && !query) throw new Error("Este catálogo do complemento está vazio.");
        importEntries(entries, list, offset > 0);
      }
      return;
    }
    const { text, base } = await loadPlaylist(url, request.signal);
    if (loadTicket !== ticket) return;
    const filename = url.pathname.split("/").pop()?.replace(/\.m3u8?$/iu, "");
    const list = saved ?? { key: `${mode} ${url.href}`, title: filename && filename !== "index" ? filename : url.hostname, mode, url: url.href };
    importEntries(parsePlaylist(text, base, mode), list);
  } catch (error) {
    if (loadTicket === ticket) feedback(error instanceof TypeError
      ? addon ? "Não foi possível ler o complemento. Confira a conexão e se o servidor permite acesso pelo navegador."
        : "O servidor não permite ler essa lista no navegador. Baixe o arquivo M3U na origem e importe-o aqui."
      : error.name === "TimeoutError" ? "A lista demorou demais para responder. Tente atualizar." : error.message, true);
  } finally {
    if (activeImport === request) {
      activeImport = null;
      const current = playlists.get(playlistFilter.value);
      if (addon && current?.addon) addonCatalog.value = String(current.addon.index);
    }
  }
}

sourceForm.addEventListener("submit", event => {
  event.preventDefault();
  const url = makeSource(address.value.trim());
  if (!url) {
    feedback("Use um link HTTPS válido, sem usuário e senha no endereço.", true);
    return;
  }
  const mode = contentType.value;
  if (event.submitter?.value === "list" || /\.m3u$/iu.test(url.pathname) || isAddonManifest(url)) {
    void importRemote(url, mode);
    return;
  }
  ++loadTicket;
  activeImport?.abort();
  feedback("");
  const candidate = remoteEntry(url, mode);
  candidate.direct = true;
  addEntries([candidate]);
  showLibrary("mine");
  playlistFilter.value = "";
  const record = sources.get(candidate.key) ?? candidate;
  record.direct = true;
  start(record);
});

const playlistFile = get("playlist-file");
get("open-playlist").addEventListener("click", () => playlistFile.click());
playlistFile.addEventListener("change", async () => {
  const [file] = playlistFile.files;
  playlistFile.value = "";
  if (!file) return;
  const ticket = ++loadTicket;
  activeImport?.abort();
  const mode = contentType.value;
  if (file.size > LIST_BYTES) {
    feedback("A lista precisa ter até 16 MiB.", true);
    return;
  }
  feedback("Lendo lista…");
  try {
    const text = await file.text();
    const list = { key: "file:" + JSON.stringify([mode, file.name.slice(0, 100), file.size, file.lastModified]),
      title: file.name.slice(0, 100), mode, local: true };
    const entries = parsePlaylist(text, undefined, mode);
    if (ticket !== loadTicket) return;
    if (!entries.length || (!playlists.has(list.key) && playlists.size >= PLAYLIST_LIMIT)) {
      importEntries(entries, list);
      return;
    }
    await storedPlaylistFile("put", list.key, text);
    if (ticket === loadTicket) importEntries(entries, list);
  } catch {
    if (ticket === loadTicket) feedback("Não foi possível ler ou guardar o arquivo M3U neste perfil.", true);
  }
});

get("refresh-list").addEventListener("click", () => {
  void openSavedPlaylist(playlists.get(playlistFilter.value), true);
});
addonCatalog.addEventListener("change", () => {
  const list = playlists.get(playlistFilter.value);
  const url = makeSource(list?.url);
  if (url && list.addon) {
    clearTimeout(addonSearchTimer);
    search.value = "";
    void importRemote(url, list.mode, list, Number(addonCatalog.value));
  }
});
get("remove-list").addEventListener("click", async () => {
  const key = playlistFilter.value;
  const list = playlists.get(key);
  if (!list) return;
  ++loadTicket;
  activeImport?.abort();
  try {
    if (list.local) await storedPlaylistFile("delete", key);
  } catch {
    feedback("Não foi possível remover este arquivo salvo.", true);
    return;
  }
  removePlaylistEntries(key);
  playlists.delete(key);
  updatePlaylistOptions();
  saveLibraryView();
  renderList(true);
  const saved = savePlaylists();
  feedback(saved ? "Lista removida." : "Não foi possível guardar a remoção neste perfil.", !saved);
});

const videoFile = get("video-file");
get("open-video").addEventListener("click", () => { reopenFile = null; videoFile.click(); });
videoFile.addEventListener("cancel", () => { reopenFile = null; });
videoFile.addEventListener("change", () => {
  const [file] = videoFile.files;
  videoFile.value = "";
  if (!file) return;
  loadTicket++;
  activeImport?.abort();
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
  if (!upcoming) { showLibrary("mine"); playlistFilter.value = ""; }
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
libraryTabs.forEach(tab => tab.addEventListener("click", () => {
  const changed = libraryView !== tab.dataset.library;
  if (changed) {
    ++loadTicket;
    activeImport?.abort();
  }
  showLibrary(tab.dataset.library);
  const list = changed && libraryView === "mine" ? playlists.get(playlistFilter.value) : null;
  if (list?.addon?.query) void importRemote(new URL(list.url), list.mode, list, list.addon.index);
  else void openSavedPlaylist(list);
}));
for (const field of [region, genre, playlistFilter]) field.addEventListener("change", () => renderList(true));
playlistFilter.addEventListener("change", () => {
  ++loadTicket;
  activeImport?.abort();
  saveLibraryView();
  void openSavedPlaylist(playlists.get(playlistFilter.value));
});
themeToggle.addEventListener("click", () => {
  themeToggle.setAttribute("aria-pressed", String(themeToggle.getAttribute("aria-pressed") !== "true"));
  renderList(true);
});
let initialView;
try { initialView = JSON.parse(localStorage.getItem(LIBRARY_VIEW_KEY) ?? "null"); } catch {}
const initialList = playlists.has(initialView?.list) ? initialView.list : playlists.keys().next().value;
updatePlaylistOptions(initialList);
if (["catalog", "mine", "services"].includes(initialView?.view)) showLibrary(initialView.view);
else if (initialList) showLibrary("mine");
if (libraryView === "mine") void openSavedPlaylist(playlists.get(playlistFilter.value));
get("feature-live").addEventListener("click", () => {
  setMode("live");
  document.querySelector('[data-mode="live"]').focus();
});
get("feature-play").addEventListener("click", () => {
  if (!featured) return;
  start(featured);
  get("screen").scrollIntoView({ block: "nearest" });
  video.focus({ preventScroll: true });
});

const playerBox = get("watch-layout");
const picture = video.parentElement;
const playbackActions = get("video-actions");
const fullscreenButton = get("fullscreen");
const skipBack = get("skip-back");
const skipForward = get("skip-forward");
const desktopFullscreen = location.origin === "https://brisa.invalid" && globalThis.chrome?.webview;
playerBox.classList.toggle("wrapper-fullscreen-only", !desktopFullscreen);
new ResizeObserver(() => {
  picture.style.setProperty("--video-actions-height", `${playbackActions.offsetHeight}px`);
}).observe(playbackActions);

function syncNativeFullscreenControl(inRoom) {
  video.controlsList?.toggle("nofullscreen", inRoom || !desktopFullscreen
    || playerBox.classList.contains("native-fullscreen"));
}
syncNativeFullscreenControl(false);

function documentFullscreenElement() {
  return document.fullscreenElement ?? document.webkitFullscreenElement;
}

function fullscreenElement() {
  if (playerBox.classList.contains("native-fullscreen")) return playerBox;
  return documentFullscreenElement();
}

globalThis.brisaSetPlayerFullscreen = function (enabled) {
  playerBox.classList.toggle("native-fullscreen", enabled === true && !get("screen").hidden);
  syncNativeFullscreenControl(!get("room-panel").hidden);
  refreshFullscreen();
};
async function toggleFullscreen() {
  if (!session) return;
  if (desktopFullscreen) {
    desktopFullscreen.postMessage(!fullscreenElement());
    return;
  }
  try {
    if (fullscreenElement()) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else document.webkitExitFullscreen?.();
    } else {
      if (playerBox.requestFullscreen) await playerBox.requestFullscreen();
      else if (playerBox.webkitRequestFullscreen) playerBox.webkitRequestFullscreen();
      else status("A tela cheia não está disponível nesta janela.", true);
    }
  } catch {
    status("Não foi possível alternar para tela cheia.", true);
  }
}
function refreshFullscreen() {
  picture.removeAttribute("data-controls-visible");
  const full = !!fullscreenElement();
  const label = full ? "Sair da tela cheia" : "Tela cheia";
  fullscreenButton.setAttribute("aria-label", label);
  fullscreenButton.title = label;
  fullscreenButton.setAttribute("aria-pressed", String(full));
}

function seekRange() {
  const seekable = video.seekable;
  if (seekable.length) {
    for (let index = 0; index < seekable.length; index++) {
      if (video.currentTime >= seekable.start(index) && video.currentTime <= seekable.end(index)) {
        return [seekable.start(index), seekable.end(index)];
      }
    }
    const last = seekable.length - 1;
    return [seekable.start(last), seekable.end(last)];
  }
  return video.readyState && Number.isFinite(video.duration) ? [0, video.duration] : null;
}

function refreshSeek() {
  const range = seekRange();
  skipBack.disabled = !range || video.currentTime <= range[0] + .15;
  skipForward.disabled = !range || video.currentTime >= range[1] - .15;
}
function skipBy(delta) {
  if (!get("shared-controls").hidden) {
    const control = get(delta < 0 ? "room-back" : "room-forward");
    if (!control.hidden) control.click();
    return;
  }
  const range = seekRange();
  if (range) video.currentTime = Math.max(range[0], Math.min(range[1], video.currentTime + delta));
}
skipBack.addEventListener("click", () => skipBy(-10));
skipForward.addEventListener("click", () => skipBy(10));
fullscreenButton.addEventListener("click", toggleFullscreen);
picture.addEventListener("pointermove", event => {
  const bottom = picture.getBoundingClientRect().bottom;
  const controlsTop = playbackActions.getBoundingClientRect().top;
  picture.toggleAttribute("data-controls-visible", event.clientY >= Math.min(controlsTop, bottom - 56));
});
picture.addEventListener("pointerleave", () => picture.removeAttribute("data-controls-visible"));
picture.addEventListener("keydown", () => picture.setAttribute("data-controls-visible", ""));
document.addEventListener("fullscreenchange", refreshFullscreen);
document.addEventListener("webkitfullscreenchange", refreshFullscreen);
for (const name of ["emptied", "loadedmetadata", "durationchange", "timeupdate", "progress"]) {
  video.addEventListener(name, refreshSeek);
}
refreshSeek();
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && playerBox.classList.contains("native-fullscreen") && !get("party-dialog").open) {
    event.preventDefault();
    desktopFullscreen.postMessage(false);
    return;
  }
  if (!session || event.altKey || event.ctrlKey || event.metaKey || get("party-dialog").open
      || event.target.closest("input,textarea,select,button,[contenteditable]")) return;
  if (!playerBox.contains(event.target) && !fullscreenElement()) return;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    skipBy(event.key === "ArrowLeft" ? -10 : 10);
  } else if (event.key.toLowerCase() === "f") {
    event.preventDefault();
    void toggleFullscreen();
  }
});
search.addEventListener("input", () => {
  renderList(true);
  clearTimeout(addonSearchTimer);
  const list = libraryView === "mine" ? playlists.get(playlistFilter.value) : null;
  const addon = list?.addon;
  if (!addon?.catalogs[addon.index]?.searchable) return;
  ++loadTicket;
  activeImport?.abort();
  const query = addonQuery();
  if (query === addon.query) return;
  addonSearchTimer = setTimeout(() => {
    if (libraryView === "mine" && playlists.get(playlistFilter.value) === list) {
      void importRemote(new URL(list.url), list.mode, list, addon.index, 0, query);
    }
  }, 350);
});
retryButton.addEventListener("click", () => {
  if (session?.entry.reloadAddonSource && !session.fromRoom) {
    void session.entry.reloadAddonSource();
    return;
  }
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
    featured = catalog.find(entry => entry.kind === "video" && entry.featured) ?? catalog.find(entry => entry.kind === "video");
    if (featured) {
      get("feature-type").textContent = featured.mode === "live" ? "Ao vivo" : "Filme em destaque";
      get("feature-title").textContent = featured.title;
      get("feature-note").textContent = featured.note;
    }
  })
  .catch(() => {})
  .finally(() => { catalogLoaded = true; renderList(); });

window.addEventListener("pagehide", () => rememberPosition(session, true));
