"use strict";

const get = id => document.getElementById(id);
const video = get("video");
const audioCover = get("audio-cover");
const mediaPlay = get("play-toggle");
const mediaMute = get("media-mute");
const mediaVolume = get("media-volume");
const seekPosition = get("seek-position");
const timeline = get("timeline");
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
const topic = get("topic");
const region = get("region");
const genre = get("genre");
const period = get("period");
const catalogOrder = get("catalog-order");
const minRating = get("minimum-rating");
const originFilter = get("origin-filter");
const refinements = [originFilter, minRating, topic, genre, period, region, catalogOrder];
const clearFilters = get("clear-catalog-filters");
const playlistFilter = get("playlist-filter");
const addonCatalog = get("addon-catalog");
const screen = get("screen");
const artworkStage = get("media-preview");
const stageImage = get("media-preview-art");
const mediaActions = get("video-actions");
const playingTitle = get("playing-title");
const closePreview = get("close-preview");
const restartEpisode = get("restart-episode");
const nextEpisode = get("next-episode");
const skipIntro = get("skip-intro");
const nextEpisodePrompt = get("next-episode-prompt");
const nextEpisodeTime = get("next-episode-time");
const autoplayNextSetting = get("autoplay-next-episode");
const autoplayNextLabel = autoplayNextSetting.parentElement;
const castVideo = get("cast-video");
const themeToggle = get("group-by-theme");
const moreItems = get("more-items");
const playlists = new Map();
const PLAYLISTS_KEY = "brisa-play-playlists-v2";
const ACCOUNT_SCOPE_KEY = "brisa-play-account-scope-v1";
let accountScope = "";
try {
  const savedScope = localStorage.getItem(ACCOUNT_SCOPE_KEY);
  if (/^[a-f0-9]{64}$/u.test(savedScope || "")) accountScope = savedScope;
} catch {}
function accountStorageKey(key) {
  return accountScope ? key + "::" + accountScope : key;
}
window.brisaAccountStorageKey = accountStorageKey;
window.brisaSetAccountScope = accountId => {
  const next = /^[a-f0-9]{64}$/u.test(accountId || "") ? accountId : "";
  if (next === accountScope) return false;
  accountScope = next;
  try { localStorage.setItem(ACCOUNT_SCOPE_KEY, next); } catch {}
  return true;
};
const LEGACY_PLAYLISTS_KEY = "brisa-play-playlists-v1";
const LIBRARY_VIEW_KEY = "brisa-play-library-view-v1";
const BESTCINE_ORIGIN = "https://bestcine.dpdns.org";
const PLAYER_LOCALE = "pt-BR";
const TRANSLATION_TIMEOUT = 115_000;
let activeImport = null;
let featured = null;
let highlights = [];
let pageKind = "home";
function isNovel(item) {
  return item.novela || /novela|\bsoap(?: opera)?s?\b/i.test([item.addon?.type,item.addon?.declaration,item.group,item.genre,item.note,...(item.genres || [])].join(" "));
}
function videoCategory(item) {
  if (item.mode !== "vod") return "";
  if (isNovel(item)) return "novels";
  if (item.addon) return isSeriesType(item.addon.type) ? "series" : item.addon.type;
  const labels = searchKey([item.group,item.genre,...(item.genres || [])].join(" "));
  return /\b(series?|temporada|anime|shows?)\b/.test(labels) || /\b(?:s\d{1,3}\s*e\d{1,4}|\d{1,3}x\d{1,4})\b/i.test(item.title)
    ? "series" : "movie";
}
function collectionForPage(origin = "", theme = "") {
  if (pageKind === "saved") return savedEntries(sources.values()).filter(item => !origin || item.playlists?.has(origin));
  const unique = new Map();
  for (const item of sources.values()) {
    if (origin && !item.playlists?.has(origin)) continue;
    if (theme && !item.catalogThemes?.has(theme) && discoveryMetadata(item).themeKey !== theme) continue;
    if (pageKind !== "home" && pageKind !== "explore" && videoCategory(item) !== pageKind) continue;
    const id = item.addon?.id;
    const key = /^tt\d+$/.test(id) ? item.addon.type + ":" + id : item.key;
    if (!unique.has(key)) unique.set(key,item);
  }
  return [...unique.values()];
}
function updateNavigation() {
  const page = libraryView === "catalog" ? pageKind : "explore";
  document.body.dataset.page = page;
  for (const link of document.querySelectorAll("[data-page-link]")) {
    link.setAttribute("aria-pressed",String(link.dataset.pageLink === page));
    if (link.dataset.pageLink === page && link.closest("nav") && link.parentElement.scrollWidth > link.parentElement.clientWidth)
      link.parentElement.scrollLeft = link.offsetLeft - (link.parentElement.clientWidth - link.offsetWidth) / 2;
  }
  get("collection-heading").textContent = {movie:"Filmes",series:"Séries",novels:"Novelas",saved:"Minha lista",explore:libraryView === "mine" ? "Minhas listas" : "Todos os títulos"}[page] || "";
}
function revealFilters(open) {
  get("catalog-panel").hidden = !open;
  get("toggle-filters").setAttribute("aria-expanded", String(open));
}
get("toggle-filters").onclick = () => revealFilters(get("catalog-panel").hidden);
get("catalog-panel").addEventListener("keydown", event => {
  if (event.key === "Escape") { revealFilters(false); get("toggle-filters").focus(); }
});
function navigateLibrary(page, configure) {
  if (!session && selectedAddonEntry) stop();
  ++loadTicket;
  activeImport?.abort();
  pageKind = page;
  revealFilters(false);
  listLimit = LIST_BATCH_SIZE;
  get("source-picker").open = false;
  get("input-status").hidden = true;
  search.value = "";
  resetRefinements();
  themeToggle.setAttribute("aria-pressed","false");
  filterMode = "all";
  tabs.forEach(tab => tab.setAttribute("aria-pressed",String(tab.dataset.mode === "all")));
  configure?.();
  showLibrary("catalog");
  if (session) document.querySelector(".library").scrollIntoView();
  else window.scrollTo(0,0);
}
function displayHome(available, rows) {
  function row(title, entries, page, configure) {
    if (!entries.length) return;
    const shelf = rows.add(title, page ? entries.slice(0,40) : entries);
    if (!shelf) return;
    if (page) {
      const open = makeButton("Ver tudo  ›");
      open.className = "open-section";
      open.setAttribute("aria-label", "Ver tudo em " + title);
      open.onclick = () => navigateLibrary(page, configure);
      const heading = shelf.querySelector("h2");
      const link = makeButton(title);
      link.onclick = open.onclick;
      heading.replaceChildren(link);
      heading.after(open);
    }

  }
  get("home-live").hidden = !available.some(item => item.mode === "live");
  row("Minha lista", savedEntries(available), "saved");
  row("Para você", personalizedTitles(available));
  const videos = available.filter(item => item.mode === "vod");
  for (const [page, title] of [["movie","Filmes"],["series","Séries"],["novels","Novelas"]])
    row(title, videos.filter(item => videoCategory(item) === page), page);
  row("Ao vivo agora", available.filter(item => item.mode === "live"), "explore", () => {
    filterMode = "live";
    tabs.forEach(tab => tab.setAttribute("aria-pressed",String(tab.dataset.mode === filterMode)));
  });
  const recent = videos.filter(item => discoveryMetadata(item).year).sort((a,b) => discoveryMetadata(b).year - discoveryMetadata(a).year);
  row("Mais recentes", recent.slice(0,40), "explore", () => { catalogOrder.value = "recent"; });
  const rated = videos.filter(item => item.rating >= 8).sort((a,b) => b.rating - a.rating);
  row("Bem avaliados", rated.slice(0,40), "explore", () => { minRating.value = "8"; catalogOrder.value = "rating"; });
  const groups = new Map();
  for (const entry of videos) {
    const data = discoveryMetadata(entry);
    for (const label of new Set(data.genres)) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(entry);
    }
  }
  for (const [label, entries] of [...groups].filter(([,v])=>v.length >= 4).sort((a,b)=>b[1].length-a[1].length).slice(0,5))
    row(label, entries, "explore", () => { genre.value = searchKey(label); });
  row("Todos os títulos", available, "explore");
}
function paintHeroSave() {
  const active = featured && isSaved(featured);
  get("feature-save").setAttribute("aria-pressed",String(!!active));
  get("feature-save").setAttribute("aria-label",active ? "Remover da minha lista" : "Adicionar à minha lista");
  get("feature-save").textContent = active ? "✓" : "+";
}
function spotlight(entry) {
  featured = entry;
  get("featured").hidden = !entry;
  if (!entry) return;
  const art = entry.background || entry.art;
  if (get("feature-image").getAttribute("src") !== art) setArtwork(get("feature-image"),art);
  get("feature-title").textContent = entry.title;
  get("feature-subtitle").textContent = "";
  get("feature-type").textContent = [entry.year,entry.genre || entry.genres?.[0],entry.novela ? "Novela" : entry.addon?.type === "series" ? "Série" : entry.runtime].filter(Boolean).join("   ·   ");
  get("feature-note").textContent = entry.descriptionPt || entry.description || entry.note || "";
  get("feature-details").hidden = !entry.addon;
  get("feature-live").hidden = !!entry.addon;
  const trailer = get("feature-trailer");
  trailer.hidden = !/^[\w-]{11}$/.test(entry.trailerId || "");
  if (!trailer.hidden) trailer.href = "https://www.youtube.com/watch?v=" + entry.trailerId;
  else trailer.removeAttribute("href");
  get("feature-controls").hidden = highlights.length < 2;
  get("feature-dots").replaceChildren(...highlights.map(item => {
    const dot = document.createElement("i");
    dot.classList.toggle("current",item === entry);
    return dot;
  }));
  paintHeroSave();
  showRating(get("feature-rating"),entry.rating);
}


function moveSpotlight(step) {
  spotlight(highlights[(highlights.indexOf(featured) + step + highlights.length) % highlights.length]);
}
get("feature-next").onclick = () => moveSpotlight(1);
get("feature-prev").onclick = () => moveSpotlight(-1);

const LIST_BYTES = 16 * 1024 * 1024;
const ADDON_BYTES = 4 * 1024 * 1024;
const ADDON_STREAM_SPEC_VERSION = 2;
const SOURCE_LIMIT = 20_000;
const LIST_BATCH_SIZE = 84;
let listLimit = LIST_BATCH_SIZE;
let listFeed = null;
const PLAYLIST_LIMIT = 24;
const STORED_PLAYLIST_LIMIT = 26; // Inclui os dois espaços extras das compilações de teste anteriores.
const RETRY_DELAY = [1500, 3500, 7000];
const ADDON_PROVIDER_TIMEOUT = 10_000;
const ADDON_START_TIMEOUT = 15_000;
const httpVideoOptions = get("http-video-options");
let mp4Serial = 0;
const NEXT_EPISODE_DELAY = 8000;
const NEXT_EPISODE_KEY = "brisa-play-next-episode-v1";
const MEDIA_ACCESS_ERRORS = new Map([
  [401, "O servidor da transmissão exige autenticação (HTTP 401)."],
  [403, "A origem recusou a transmissão (HTTP 403). Confira a sessão, a validade do link e a disponibilidade na sua região."],
  [404, "A origem não encontrou a transmissão (HTTP 404). Atualize a lista ou escolha outra fonte."],
  [410, "A origem removeu a transmissão (HTTP 410). Atualize a lista."],
  [415, "A origem enviou um formato que este player não reconhece (HTTP 415)."],
  [429, "A origem limitou os acessos (HTTP 429). Aguarde antes de tentar novamente."],
  [451, "A origem informou uma restrição legal para esta transmissão (HTTP 451)."],
]);
const sources = new Map();
function notifyAccountLibraryChanged() {
  if (!window.__brisaCloudApplying) window.dispatchEvent(new Event("brisa-library-changed"));
}
let libraryView = "catalog";
let filterMode = "all";
let session = null;
let tvRequest = null;
let loadTicket = 0;
let addonPlayback = null;
let addonPlaybackSerial = 0;
let selectedAddonEntry = null;
let addonStreamRequest = null;
let addonSearchTimer = null;
let playlistDatabase;

function makeSource(raw, base, allowHttp = false) {
  if (typeof raw !== "string" || !raw || raw.length > 8192 || /[\u0000-\u0020\u007f]/u.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if ((url.protocol !== "https:" && !(allowHttp && url.protocol === "http:"))
        || !url.hostname || url.username || url.password || url.origin === location.origin) return null;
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

function iconLabel(button, label, icon) {
  button.setAttribute("aria-label", label);
  button.title = label;
  if (icon) button.querySelector("use")?.setAttribute("href", "#icon-" + icon);
}

function setArtwork(image, raw, onMissing) {
  const url = makeSource(raw);
  image.hidden = true;
  image.removeAttribute("src");
  if (!url) return;
  image.referrerPolicy = "no-referrer";
  image.decoding = "async";
  image.onload = () => { image.hidden = false; };
  image.onerror = () => { image.hidden = true; onMissing?.(); };
  image.src = url.href;
}

function isAddonManifest(url) {
  return /\/manifest\.json$/iu.test(url.pathname);
}

const HISTORY_KEY = "brisa-play-progress-v1";
const HISTORY_LIMIT = 120;
let viewing = new Map();
let reopenFile = null;
try { autoplayNextSetting.checked = localStorage.getItem(accountStorageKey(NEXT_EPISODE_KEY)) !== "off"; } catch {}
try {
  const saved = JSON.parse(localStorage.getItem(accountStorageKey(HISTORY_KEY)) ?? "[]");
  if (Array.isArray(saved)) {
    viewing = new Map(saved.slice(0, HISTORY_LIMIT).flatMap(item => {
      if (!item || typeof item.key !== "string" || typeof item.title !== "string"
          || !Number.isFinite(item.position) || item.position < 3 || !Number.isFinite(item.updated)
          || (!item.local && !makeSource(item.url) && !item.key.startsWith("series:") && !item.key.startsWith("movie:"))) return [];
      return [[item.key, item]];
    }));
  }
} catch {}

function persistViewing() {
  viewing = new Map([...viewing].sort((a,b) => b[1].updated - a[1].updated).slice(0, HISTORY_LIMIT));
  try { localStorage.setItem(accountStorageKey(HISTORY_KEY), JSON.stringify([...viewing.values()])); notifyAccountLibraryChanged(); } catch {}
}

function historyKey(entry) {
  if (entry.mode !== "vod") return null;
  if (entry.mediaInfo?.episodeContext) return entry.mediaInfo.episodeContext.historyKey;
  if (entry.mediaInfo?.addon) return movieHistoryKey(entry.mediaInfo);
  if (entry.local) return entry.fileKey;
  const url = makeSource(entry.url);
  // A URL with query parameters can be signed or contain personal credentials.
  return url && !url.search ? url.href : null;
}

function movieHistoryKey(entry) {
  const { type, id } = entry.addon ?? {};
  if (type !== "movie" || !addonId(id)) return null;
  return "movie:" + (/^tt\d+$/u.test(id) ? id : favoriteId(entry));
}

function storedArt(value) {
  const url = makeSource(value);
  return url && !url.search && ["images.metahub.space","image.tmdb.org","m.media-amazon.com"].includes(url.hostname)
    ? url.href : undefined;
}
const watchedKey = "brisa-play-watched-v1";
let watched = new Set();
try {
  const items = JSON.parse(localStorage.getItem(accountStorageKey(watchedKey)) || "[]");
  if (Array.isArray(items)) watched = new Set(items.filter(id => typeof id === "string" && id.length < 1100).slice(-300));
} catch {}
function markWatched(key) {
  if (!key || !/^(?:movie|series):/.test(key) || watched.has(key)) return;
  watched.add(key);
  if (watched.size > 300) watched.delete(watched.values().next().value);
  try { localStorage.setItem(accountStorageKey(watchedKey),JSON.stringify([...watched])); notifyAccountLibraryChanged(); } catch {}
}
function incompleteAddonVideo(entry, duration) {
  const info = entry.mediaInfo;
  if (entry.mode !== "vod" || entry.local || entry.audio || !info || !Number.isFinite(duration) || duration <= 0) return false;
  const episode = info.episodeContext?.episode;
  if (!episode && info.addon?.type !== "movie") return false;
  // A series average can be much longer than a special or a short episode.
  const runtime = episode ? episode.runtime : info.runtime;
  const minutes = /^\s*(\d+(?:\.\d+)?)\s*(?:min(?:ute|uto)?s?\.?)?\s*$/iu.exec(runtime)?.[1];
  return duration < 15 || (minutes > 0 && minutes <= 600 && duration < Number(minutes) * 60 * .6);
}

function rejectIncompleteVideo(state) {
  if (session !== state || state.incomplete) return true;
  if (state.failed || (tvRequest?.playing && tvRequest.state === state)) return false;
  if (!incompleteAddonVideo(state.entry, video.duration)) return false;
  state.incomplete = true;
  const fallback = state.entry.rejectSource?.();
  state.automaticSources ??= fallback;
  fail(state, "A fonte enviou um vídeo curto ou incompleto. Tente outra fonte.", false);
  return true;
}

function rememberPosition(state, force = false) {
  if (!state?.historyKey || state.restoring) return;
  const position = state.tvPosition ?? video.currentTime;
  const duration = state.tvDuration ?? video.duration;
  if (state.incomplete || incompleteAddonVideo(state.entry, duration)) return;
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return;
  const now = Date.now();
  if (!force && now - (state.savedAt ?? 0) < 1500) return;
  state.savedAt = now;
  const key = state.historyKey;
  const series = state.entry.mediaInfo?.episodeContext?.resume;
  if ((state.tvPosition != null ? state.tvEnded : video.ended) || (!series && duration - position < Math.min(20, duration * .04))) {
    markWatched(key);
    if (viewing.delete(key)) { persistViewing(); renderResume(); }
    return;
  }
  if (position < 3) return;
  const { entry } = state;
  if (series && !state.prunedSeries) {
    for (const [otherKey, item] of viewing) {
      if (item.series?.id === series.id && (item.series.origin === series.origin || /^tt\d+$/.test(series.id))) viewing.delete(otherKey);
    }
    state.prunedSeries = true;
  }
  const info = entry.mediaInfo;
  const scene = storedArt(info?.episodeContext?.episode?.thumbnail) || storedArt(info?.scene);
  const art = storedArt(info?.background) || storedArt(entry.art);
  const addon = info?.addon;
  const movie = !series && addon?.type === "movie" ? { id: addon.id, origin: addon.manifestUrl.origin,
    providerId: playlists.get("all " + addon.manifestUrl.href)?.providerId } : undefined;
  const category = viewing.get(key)?.category === "novels" ? "novels" : videoCategory(info ?? entry);
  viewing.set(key, { key, title: entry.title, category, position, duration, updated: now, local: !!entry.local, series, movie, scene, art,
    favorite: favoriteId(info ?? entry), year: addonText(info?.year, 30), rating: info?.rating,
    genres: historyGenres(info ?? entry),
    ...(entry.local || series || key.startsWith("movie:") ? {} : { url: entry.url, hls: entry.hls }) });
  persistViewing();
  if (!state.resumeShown || force) { state.resumeShown = true; renderResume(); }
}

function formatTime(seconds) {
  const i = Math.floor(seconds);
  return [Math.floor(i / 60), String(i % 60).padStart(2, "0")].join(":");
}

// Use the current installation URL. Viewing history stores no manifest or temporary video URL for add-ons.
function activeAddon(list) {
  return list?.mode === "all" && !list.disabled && !list.configurationRequired;
}

function installedAddonEntry(entry) {
  return activeAddon(playlists.get("all " + entry.addon?.manifestUrl?.href));
}

function resumeAddonEntry(item) {
  const type = item.series ? "series" : "movie";
  const saved = item.series ?? item.movie;
  const imdb = /^movie:(tt\d+)$/u.exec(item.key)?.[1];
  const id = saved?.id ?? imdb;
  if (!addonId(id) || (item.series && !addonId(item.series.episodeId))) return;
  if (imdb || saved) {
    const loaded = [...sources.values()].find(entry => entry.addon?.type === type
      && entry.addon.id === id && (imdb || entry.addon.manifestUrl?.origin === saved.origin)
      && installedAddonEntry(entry));
    if (loaded) return loaded;
  }
  const list = [...playlists.values()].find(list => activeAddon(list) && (saved
    ? (!saved.providerId || !list.providerId || list.providerId === saved.providerId) && makeSource(list.url)?.origin === saved.origin
    : list.streamSpecs?.length && supportsAddonResource(list.streamSpecs, type, id)));
  if (!list) return;
  const manifestUrl = makeSource(list.url);
  if (!manifestUrl) return;
  const key = JSON.stringify([manifestUrl.href, type, id]);
  return sources.get(key) || { key, title: item.series?.title || item.title, mode: "vod",
    addon: { manifestUrl, type, id, streams: list.streamSpecs, metadata: list.addon?.metadata } };
}

// Match favorites only against loaded content. Do not store manifest or playback URLs.
const SAVED_TITLES_KEY = "brisa-play-saved-titles-v1";
const favoriteButtons = new WeakMap();
let savedTitleIds = new Set();
try {
  const values = JSON.parse(localStorage.getItem(accountStorageKey(SAVED_TITLES_KEY)) || "[]");
  if (Array.isArray(values)) savedTitleIds = new Set(values.filter(id => typeof id === "string" && /^[a-f0-9]{16}$/u.test(id)));
} catch {}

function favoriteId(entry) {
  if (!entry || entry.local) return "";
  const { type, id, manifestUrl } = entry.addon || {};
  const identity = id
    ? [type, /^tt\d+$/u.test(id) ? "imdb" : manifestUrl?.origin, id]
    : [entry.kind, entry.mode, makeSource(entry.url, undefined, true)?.origin, entry.channelId || entry.title];
  // Compact lookup key, never used for authentication.
  const text = JSON.stringify(identity);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

function isSaved(entry) {
  return savedTitleIds.has(favoriteId(entry));
}

function savedEntries(entries) {
  if (!savedTitleIds.size) return [];
  const matches = new Map();
  for (const entry of entries) {
    const id = favoriteId(entry);
    if (savedTitleIds.has(id) && !matches.has(id)) matches.set(id, entry);
    if (matches.size === savedTitleIds.size) break;
  }
  return [...savedTitleIds].reverse().map(id => matches.get(id)).filter(Boolean);
}

function paintFavorite(button, entry) {
  const saved = isSaved(entry);
  button.setAttribute("aria-pressed", String(saved));
  button.setAttribute("aria-label", "Minha lista · " + entry.title);
  button.title = saved ? "Retirar da minha lista" : "Adicionar à minha lista";
  button.textContent = saved ? "✓" : "+";
}

window.addEventListener("brisa-account-library-imported", event => {
  const data = event.detail;
  if (!data || !Array.isArray(data.viewing) || !Array.isArray(data.watched) || !Array.isArray(data.favorites)) return;
  viewing = new Map(data.viewing.filter(item => item && typeof item.key === "string" && typeof item.title === "string"
    && Number.isFinite(item.position) && item.position >= 3 && Number.isFinite(item.updated))
    .map(item => [item.key, item]));
  persistViewing();
  watched = new Set(data.watched.filter(value => typeof value === "string" && value.length < 1100).slice(-300));
  try { localStorage.setItem(accountStorageKey(watchedKey), JSON.stringify([...watched])); } catch {}
  savedTitleIds = new Set(data.favorites.filter(value => typeof value === "string" && /^[a-f0-9]{16}$/u.test(value)).slice(-500));
  try { localStorage.setItem(accountStorageKey(SAVED_TITLES_KEY), JSON.stringify([...savedTitleIds])); } catch {}
  if (data.preferences?.autoplayNext === "on" || data.preferences?.autoplayNext === "off") {
    autoplayNextSetting.checked = data.preferences.autoplayNext === "on";
    try { localStorage.setItem(accountStorageKey(NEXT_EPISODE_KEY), data.preferences.autoplayNext); } catch {}
  }
  renderResume();
  renderList();
  paintHeroSave();
  for (const button of document.querySelectorAll(".card-favorite")) {
    const item = favoriteButtons.get(button);
    if (item) paintFavorite(button, item);
  }
});

function toggleSaved(entry) {
  const id = favoriteId(entry);
  if (!id) return false;
  const next = new Set(savedTitleIds);
  if (!next.delete(id)) next.add(id);
  try { localStorage.setItem(accountStorageKey(SAVED_TITLES_KEY), JSON.stringify([...next])); notifyAccountLibraryChanged(); }
  catch {
    feedback("Não foi possível salvar sua lista neste dispositivo.", true);
    return isSaved(entry);
  }
  savedTitleIds = next;
  for (const button of document.querySelectorAll(".card-favorite")) {
    const item = favoriteButtons.get(button);
    if (item) paintFavorite(button, item);
  }
  document.dispatchEvent(new CustomEvent("brisa-saved-change", { detail: { entry, saved: next.has(id) } }));
  return next.has(id);
}

function resumeCard(item, resumeAddon) {
  const loaded = resumeAddon || sources.get("vod " + item.url);
  return { ...item, mode: "vod", resumeAddon, note: "Retomar em " + formatTime(item.position),
    year: loaded?.year || item.year, rating: loaded?.rating || item.rating,
    art: loaded?.art, background: loaded?.background, scene: storedArt(item.scene) || loaded?.scene,
    resumeArt: storedArt(item.art) };
}

function resumeCategory(item, addon) {
  // Older history records predate the category field. Prefer catalog metadata over a title guess.
  const source = addon || sources.get("vod " + item.url);
  if (item.category === "novels" || isNovel(item) || (source && isNovel(source))) return "novels";
  if (item.category === "movie" || item.category === "series") return item.category;
  if (item.series || item.key.startsWith("series:")) return "series";
  if (item.movie || item.key.startsWith("movie:")) return "movie";
  return videoCategory(source || {...item, mode:"vod"});
}

function renderResume() {
  const area = get("resume-shelf");

  const entries = [];
  const seen = new Set();
  let upgraded = false;
  const section = ["movie","series","novels"].includes(pageKind) ? pageKind : null;
  for (const item of viewing.values()) {
    if (item.position < 3 || (item.duration > 0 && item.position >= item.duration)) continue;
    const addon = resumeAddonEntry(item);
    const category = resumeCategory(item, addon);
    if (category === "novels" && item.category !== category) {
      item.category = category;
      upgraded = true;
    }
    if (section && category !== section) continue;
    if (!addon && !item.local && !makeSource(item.url)) continue;
    const identity = addon ? favoriteId(addon) : item.key;
    if (seen.has(identity)) continue;
    seen.add(identity);
    entries.push(resumeCard(item, addon));
  }
  if (upgraded) persistViewing();
  area.hidden = !entries.length;
  const signature = JSON.stringify(entries.map(item => [item.key,item.updated,item.position,item.art,item.scene,item.resumeAddon?.key]));
  if (area.resumeSignature === signature) return;
  area.resumeSignature = signature;
  for (const track of area.querySelectorAll(".shelf-track")) shelfObserver.unobserve(track);
  for (const tile of area.querySelectorAll("li")) previewObserver.unobserve(tile);
  area.replaceChildren();
  if (area.hidden) return;
  area.append(makeShelf("Continuar assistindo", entries, true, item => {
    if (item.resumeAddon) {
      const addon = resumeAddonEntry(item);
      if (addon) return void openInfo(addon, item);
      return feedback("A fonte deste título não está mais disponível.", true);
    }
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
  }, true));
}

try {
  const globalSaved = JSON.parse(localStorage.getItem(PLAYLISTS_KEY) ?? localStorage.getItem(LEGACY_PLAYLISTS_KEY) ?? "[]");
  const accountSaved = accountScope
    ? JSON.parse(localStorage.getItem(accountStorageKey(PLAYLISTS_KEY)) || "[]") : [];
  const saved = accountScope && Array.isArray(globalSaved) && Array.isArray(accountSaved)
    ? [...globalSaved.filter(entry => entry?.local === true || entry?.syncOwner === accountScope),
      ...accountSaved.filter(entry => entry?.local !== true)]
    : globalSaved;
  if (Array.isArray(saved)) {
    for (const entry of saved.slice(0, STORED_PLAYLIST_LIMIT)) {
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
        const info = mode === "all" ? {
          disabled:entry.disabled===true, info:addonInfo(entry.info),
          providerId: addonId(entry.providerId) ? entry.providerId : undefined,
          configurationRequired: entry.configurationRequired === true,
          streamSpecs: entry.streamSpecVersion === ADDON_STREAM_SPEC_VERSION
            ? storedStreamSpecs(entry.streamSpecs) : undefined,
        } : {};
        playlists.set(key, { key, url: url.href, mode, title, catalog: entry.catalog,
          syncOwner: entry.syncOwner, ...info });
      }
    }
  }
} catch {}

function updatePlaylistOptions(selected = playlistFilter.value) {
  playlistFilter.replaceChildren(option("", "Todas as listas"),
    ...[...playlists.values()].filter(list=>!list.disabled).map(list => option(list.key,
      list.configurationRequired ? `${list.title} · configurar` : list.title)));
  if (playlists.has(selected) && !playlists.get(selected).disabled) playlistFilter.value = selected;
}

function savePlaylists() {
  try {
    const stored = [...playlists.values()].map(list => {
      if (!list.local && accountScope && !list.syncOwner) list.syncOwner = accountScope;
      const { key, title, url, mode, local, catalog, providerId, configurationRequired, streamSpecs } = list;
      return local ? { key, title, mode, local }
        : { title, url, mode, catalog, providerId, configurationRequired, streamSpecs,
          disabled:list.disabled===true, info:list.info, syncOwner:list.syncOwner,
          streamSpecVersion: streamSpecs ? ADDON_STREAM_SPEC_VERSION : undefined };
    });
    if (accountScope) {
      const globalSaved = JSON.parse(localStorage.getItem(PLAYLISTS_KEY) || "[]");
      const preserved = Array.isArray(globalSaved)
        ? globalSaved.filter(item => item?.local !== true && item?.syncOwner !== accountScope) : [];
      localStorage.setItem(PLAYLISTS_KEY, JSON.stringify([...preserved, ...stored.filter(item => item.local)]));
      localStorage.setItem(accountStorageKey(PLAYLISTS_KEY), JSON.stringify(stored.filter(item => !item.local)));
    } else {
      localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(stored));
      localStorage.removeItem(LEGACY_PLAYLISTS_KEY);
    }
    notifyAccountLibraryChanged();
    return true;
  } catch { return false; }
}

// Exchange a small allowlist only. Device files, caches and viewing history stay local.
function librarySource(entry) {
  const url = makeSource(entry?.url);
  if (!url || typeof entry.title !== "string" || !["live", "vod", "all"].includes(entry.mode)
      || (entry.mode === "all") !== isAddonManifest(url)) throw Error("A cópia contém uma fonte inválida.");
  return { title: entry.title.slice(0, 100), mode: entry.mode, url: url.href,
    disabled: entry.disabled === true, configurationRequired: entry.configurationRequired === true,
    providerId: addonId(entry.providerId) ? entry.providerId : undefined };
}

function librarySnapshot(owner) {
  const local = [...playlists.values()].filter(item => !item.local);
  const ownedByAnotherAccount = local.filter(item => item.syncOwner && item.syncOwner !== owner).length;
  if (ownedByAnotherAccount) {
    throw Error(ownedByAnotherAccount + (ownedByAnotherAccount === 1
      ? " lista está vinculada a outra conta. Entre na conta original para sincronizá-la."
      : " listas estão vinculadas a outra conta. Entre na conta original para sincronizá-las."));
  }
  return local.map(librarySource);
}

function mergeLibrary(owner, remote) {
  if (!Array.isArray(remote) || remote.length > PLAYLIST_LIMIT) throw Error("Cópia inválida.");
  const cloud = new Map(), additions = new Map();
  for (const raw of remote) {
    const item = librarySource(raw), key = item.mode + " " + item.url;
    cloud.set(key, item);
    if (!playlists.has(key)) additions.set(key, { ...item, key, syncOwner: owner });
  }
  const local = librarySnapshot(owner);
  for (const item of local) cloud.set(item.mode + " " + item.url, item);
  if (cloud.size > PLAYLIST_LIMIT || playlists.size + additions.size > PLAYLIST_LIMIT) {
    throw Error("A união ultrapassa o limite de 24 fontes. Nenhuma lista foi alterada.");
  }
  return { sources: [...cloud.values()], added: additions.size, apply() {
    const claimed = [...playlists.values()].filter(item => !item.local && !item.syncOwner);
    for (const item of claimed) item.syncOwner = owner;
    for (const [key, item] of additions) playlists.set(key, item);
    if ((additions.size || claimed.length) && !savePlaylists()) {
      for (const key of additions.keys()) playlists.delete(key);
      for (const item of claimed) delete item.syncOwner;
      throw Error("Não foi possível salvar neste dispositivo. Tente sincronizar de novo.");
    }
    updatePlaylistOptions();
    addonHub.refresh();
    renderList(true);
  } };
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
  if (!list || list.disabled || (!refresh && (list.loaded || list.configurationRequired && list.streamSpecs !== undefined))) return;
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

const audioPath = /\.(?:mp3|aac|m4a|flac|oga|opus|ogg|wav)(?:\/)?$/iu;
const hlsPath = /\.m3u8?(?:\/)?$/iu;
const transportPath = /\.(?:ts|m2ts|flv)$/iu;

function remoteEntry(url, mode, name, hls = hlsPath.test(url.pathname), forceRelay = false) {
  const isHttp = url.protocol === "http:";
  const nativeHttp = isHttp && Boolean(transportBridge()) && /^\d+\.\d+\.\d+\.\d+$/u.test(url.hostname);
  const nativeHls = nativeHttp && hls;
  const canRelay = nativeHttp && !hls && mode === "live" && !audioPath.test(url.pathname)
    && !/\.(?:mp4|webm|mov|ogv|flv|mpd)$/iu.test(url.pathname);
  const target = new URL(url.href);
  if (isHttp && !canRelay && !nativeHls && !forceRelay) target.protocol = "https:";
  const pluto = url.hostname === "jmp2.uk" && /^\/plu-([0-9a-f]{24})\.m3u8$/iu.exec(url.pathname);
  return {
    key: `${mode} ${url.href}`,
    url: target.href,
    mode,
    hls,
    nativeHls,
    dash: /\.mpd$/iu.test(url.pathname),
    transport: canRelay ? "native" : transportPath.test(target.pathname) ? "direct" : "",
    streamType: /\.flv$/iu.test(target.pathname) ? "flv" : "mpegts",
    audio: audioPath.test(target.pathname),
    upgraded: isHttp && !canRelay && !nativeHls && !forceRelay,
    officialPage: pluto ? "https://pluto.tv/br/live-tv/" + pluto[1] : "",
    title: name || url.hostname,
  };
}

function playlistEntry(urlText, title, art, group, id, base, mode) {
  const url = makeSource(urlText, base, true);
  if (!url) return null;
  const entry = remoteEntry(url, mode, addonText(title, 200));
  entry.group = entry.note = addonText(group);
  entry.channelId = id;
  entry.art = makeSource(art, base)?.href;
  return entry;
}

function uniquePlaylist(entries) {
  return [...new Map(entries.filter(Boolean).map(entry => [entry.key, entry])).values()].slice(0, SOURCE_LIMIT);
}

function parsePlaylist(text, base, mode) {
  const input = text.trimStart();
  if (/^\[playlist\]/iu.test(input)) {
    const records = new Map();
    for (const match of input.matchAll(/^(file|title)(\d{1,6})\s*=\s*(.*?)\s*$/gimu)) {
      if (!records.has(match[2]) && records.size >= SOURCE_LIMIT) continue;
      const item = records.get(match[2]) ?? {};
      item[match[1].toLowerCase()] = match[3];
      records.set(match[2], item);
    }
    return uniquePlaylist([...records.values()].map(item => playlistEntry(item.file, item.title, "", "", "", base, mode)));
  }
  if (/^(?:<\?xml|<playlist\b)/iu.test(input) && !/<!DOCTYPE/iu.test(input)) {
    const xml = new DOMParser().parseFromString(input, "application/xml");
    if (xml.documentElement.localName !== "playlist") return [];
    return uniquePlaylist(Array.from(xml.getElementsByTagNameNS("*", "track")).slice(0, SOURCE_LIMIT).map(track => {
      const field = name => [...track.children].find(element => element.localName === name)?.textContent?.trim();
      return playlistEntry(field("location"), field("title"), field("image"), field("album"), "", base, mode);
    }));
  }
  const lines = text.split(/\r?\n/u);
  if (lines.some(line => line.trimStart().startsWith("#EXT-X-"))) {
    return base ? [remoteEntry(base, mode, "", true)] : [];
  }

  const entries = [];
  const seen = new Set();
  let title = "";
  let group = "";
  let artwork = "";
  let id = "";
  let describedGenres = [];
  let year = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const metadata = line.slice(8, 8200);
      title = /^(?:[^",]|"[^"]*")*,(.*)$/u.exec(metadata)?.[1].trim().slice(0, 200) ?? "";
      group = /(?:^|\s)group-title="([^"]{1,160})"/iu.exec(metadata)?.[1].trim() ?? "";
      artwork = /(?:^|\s)tvg-logo="([^"]{1,2048})"/iu.exec(metadata)?.[1].trim() ?? "";
      id = /(?:^|\s)tvg-id="([^"]{1,160})"/iu.exec(metadata)?.[1].trim() ?? "";
      describedGenres = (/(?:^|\s)tvg-genre="([^"]{1,160})"/iu.exec(metadata)?.[1] ?? "").split(/[,|;]/u).slice(0, 5);
      year = /(?:^|\s)tvg-year="(\d{4})"/iu.exec(metadata)?.[1] ?? "";
      continue;
    }
    if (line.startsWith("#EXTGRP:")) {
      group = line.slice(8, 168).trim();
      continue;
    }
    if (line.startsWith("#")) continue;
    const entry = playlistEntry(line, title, artwork, group, id, base, mode);
    if (entry && !seen.has(entry.key)) {
      seen.add(entry.key);
      entry.genres = describedGenres;
      entry.year = year;
      entries.push(entry);
    }
    title = "";
    group = "";
    artwork = "";
    id = "";
    describedGenres = [];
    year = "";
    if (entries.length >= SOURCE_LIMIT) break;
  }
  return entries;
}

function feedback(message, error = false) {
  inputStatus.hidden = !message;
  inputStatus.textContent = message;
  inputStatus.dataset.error = String(error);
}

const loadingPanel = get("player-loading");
let loadingOwner, loadingTimer;
function loading(owner, label) {
  if (!label && owner !== loadingOwner) return;
  clearTimeout(loadingTimer);
  loadingOwner = label ? owner : null;
  if (!label) {
    loadingPanel.hidden = true;
    return;
  }
  get("loading-label").textContent = label;
  if (loadingPanel.hidden) loadingTimer = setTimeout(() => { loadingPanel.hidden = false; }, 220);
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
  if (changed) {
    search.value = "";
    resetRefinements();
  }
  libraryView = view;
  if (view !== "catalog") { pageKind = "explore"; revealFilters(true); }
  updateNavigation();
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

const previewLoads = new WeakMap();
const previewObserver = new IntersectionObserver(changes => {
  for (const { target, isIntersecting } of changes) {
    if (!isIntersecting) continue;
    previewObserver.unobserve(target);
    previewLoads.get(target)?.();
  }
}, { rootMargin: "200px" });
const imdbCache = new Map();
const imdbQueue = [];
let imdbActive = 0;

function pumpMetadataQueue() {
  while (imdbActive < 4 && imdbQueue.length) {
    const { url, resolve, cached } = imdbQueue.shift();
    imdbActive++;
    const abort = AbortSignal.timeout(7000);
    loadAddonJson(url, abort, "meta")
      .then(result => result?.meta ?? null, () => null)
      .then(meta => {
        if (!meta) cached.retryAt = Date.now() + 30_000;
        resolve(meta);
      })
      .finally(() => { imdbActive--; pumpMetadataQueue(); });
  }
}

function previewMetadata(entry, priority = false) {
  const { type, id, metadata, manifestUrl } = entry.addon ?? {};
  if (!manifestUrl) return Promise.resolve(null);
  // Metadata must come only from the add-on that supplied this entry.
  // IMDb IDs are identifiers, not permission to query an uninstalled provider.
  if (!installedAddonEntry(entry)) return Promise.resolve(null);
  const requestedType = addonResourceType(metadata, type, id);
  if (!requestedType) return Promise.resolve(null);
  const url = addonResource(manifestUrl, "meta", requestedType, id);
  const key = url.href;
  const previous = imdbCache.get(key);
  if (previous?.retryAt <= Date.now()) imdbCache.delete(key);
  if (!imdbCache.has(key)) {
    if (imdbCache.size >= 700) imdbCache.delete(imdbCache.keys().next().value);
    const cached = {};
    cached.promise = new Promise(resolve => {
      const job = { url, resolve, cached };
      if (priority) imdbQueue.unshift(job);
      else imdbQueue.push(job);
    });
    imdbCache.set(key, cached);
    pumpMetadataQueue();
  } else if (priority) {
    const index = imdbQueue.findIndex(job => job.url.href === key);
    if (index > 0) imdbQueue.unshift(imdbQueue.splice(index, 1)[0]);
  }
  return imdbCache.get(key).promise;
}

function showRating(badge, value) {
  badge.hidden = !value;
  if (!value) return;
  const brand = document.createElement("strong");
  brand.textContent = "IMDb";
  badge.replaceChildren(brand, document.createTextNode(value.toLocaleString(PLAYER_LOCALE, { minimumFractionDigits: 1 })));
  badge.setAttribute("aria-label", `Nota IMDb de ${value.toLocaleString(PLAYER_LOCALE)} em 10`);
}

function hydrateCard(tile, image, badge, entry) {
  if (!tile.isConnected) return;
  const hasArtwork = makeSource(entry.art);
  const addArtwork = candidates => {
    const urls = [...new Set(candidates)].filter(url => url && url !== entry.art);
    function next() { if (tile.isConnected && urls.length) setArtwork(image, urls.shift(), next); }
    return next;
  };
  if (entry.mode === "live") {
    const directory = async () => {
      if (!tile.isConnected) return;
      const meta = await previewMetadata(entry);
      const photo = addonDetails(meta).art;
      const useDirectory = async () => {
        if (!tile.isConnected) return;
        const urls = await globalThis.brisaChannelLogos?.({ id: entry.channelId, title: entry.title, region: entry.region });
        addArtwork(urls ?? [])();
      };
      if (photo && photo !== entry.art) setArtwork(image, photo, useDirectory);
      else void useDirectory();
    };
    if (hasArtwork) setArtwork(image, entry.art, directory);
    else void directory();
    return;
  }
  const target = entry.resumeAddon || entry;
  let metadata;
  const loadMetadata = () => {
    const records = () => entry.series && target.addon
      ? loadEntryMetadata(target, AbortSignal.timeout(7000))
      : previewMetadata(target).then(details => ({ details }));
    metadata ??= records().then(({ details, records = [] }) => {
      if (!tile.isConnected) return {};
      const extra = addonDetails(details, target.addon?.manifestUrl);
      if (!entry.year && extra.year) {
        entry.year = extra.year;
        catalogMetadata.delete(entry);
        tile.querySelector(".card-year").textContent = entry.year;
      }
      if (!entry.rating && extra.rating) entry.rating = extra.rating;
      if (!entry.genres?.length && extra.genres.length) {
        entry.genres = extra.genres;
        catalogMetadata.delete(entry);
      }
      showRating(badge, entry.rating);
      const thumbnail = entry.series && addonEpisodesFor([details, ...records], true, target.addon?.manifestUrl)
        .find(episode => episode.id === entry.series.episodeId)?.thumbnail;
      return { ...extra, thumbnail };
    }, () => ({}));
    return metadata;
  };
  const tried = new Set();
  function showArtwork(raw, next) {
    if (!tile.isConnected) return;
    const url = raw.map(value => makeSource(value)?.href).find(value => value && !tried.has(value));
    if (!url) return next?.();
    tried.add(url);
    setArtwork(image, url, () => showArtwork(raw, next));
  }
  const episode = entry.series && addonEpisodesFor([{ videos: target.addon?.videos }], true, target.addon?.manifestUrl)
    .find(episode => episode.id === entry.series.episodeId);
  showArtwork([episode?.thumbnail, entry.resumeAddon && entry.scene], () => {
    if (entry.resumeAddon) void loadMetadata().then(extra => showArtwork([
      extra.thumbnail, extra.scene, entry.resumeArt, entry.background, extra.background, entry.art, extra.art,
    ]));
    else showArtwork([entry.resumeArt, entry.background, entry.art], () => {
      void loadMetadata().then(extra => showArtwork([extra.scene, extra.background, extra.art]));
    });
  });
  if (!entry.rating || !entry.year) void loadMetadata();
}

function makeCard(entry, builtIn, selectEntry, removeEntry) {
  const tile = document.createElement("li");
  tile.sourceEntry = entry;
  const card = makeButton("");
  card.className = "catalog-entry";
  card.dataset.entry = entry.key ?? "";
  if (session?.entry === entry) card.setAttribute("aria-current", "true");
    card.addEventListener("click", () => {
      // Shelves may provide a specialized selection flow (notably Continue Watching).
      // Preserve it so resume metadata and the saved episode/position reach playback.
      if (selectEntry) selectEntry(entry);
      else openInfo(entry);
    });

  const art = document.createElement("span");
  art.className = "card-art";
  art.dataset.tone = tones.get(`${entry.region}:${entry.genre}`) ?? tones.get(entry.genre) ?? "green";
  art.setAttribute("aria-hidden", "true");
  art.textContent = entry.mark ?? (entry.mode === "live" ? "Ao vivo" : "▶");
  const image = document.createElement("img");
  image.alt = "";
  image.hidden = true;
  art.dataset.poster = String(entry.mode === "vod" && Boolean(entry.addon));
  art.dataset.logo = String(entry.mode === "live");
  art.append(image);
  const movieKey = movieHistoryKey(entry);
  if (movieKey && watched.has(movieKey)) {
    const seen = document.createElement("span");
    seen.className = "card-remaining";
    seen.textContent = "✓ Assistido";
    art.append(seen);
  }
  if (Number.isFinite(entry.position) && Number.isFinite(entry.duration) && entry.duration > 0) {
    const time = document.createElement("span");
    time.className = "card-remaining";
    const left = Math.max(0, entry.duration - entry.position);
    time.textContent = left < 60 ? "Menos de 1 min" : Math.ceil(left / 60) + " min restantes";
    const progress = document.createElement("progress");
    progress.max = entry.duration;
    progress.value = Math.max(0, Math.min(entry.position, entry.duration));
    art.append(time, progress);
    card.setAttribute("aria-label", entry.title + " · " + entry.note + " · " + time.textContent);
  }
  const copy = document.createElement("span");
  copy.className = "card-copy";
  const title = document.createElement("strong");
  title.textContent = entry.title;
  title.title = entry.title;
  const rating = document.createElement("span");
  rating.className = "imdb-badge";
  showRating(rating, entry.rating);
  const year = document.createElement("span");
  year.className = "card-year";
  year.textContent = entry.year || "";
  copy.append(title, year, rating);
  if (entry.note) {
    const note = document.createElement("small");
    note.textContent = entry.note;
    copy.append(note);
  }
  const action = document.createElement("span");
  action.className = "card-action";
  action.textContent = "Detalhes";
  copy.append(action);
  card.append(art, copy);
  tile.append(card);
  if (!entry.local && !removeEntry && !Number.isFinite(entry.position)) {
    const favorite = makeButton("");
    favorite.className = "card-favorite";
    favoriteButtons.set(favorite, entry);
    paintFavorite(favorite, entry);
    favorite.addEventListener("click", () => toggleSaved(entry));
    tile.append(favorite);
  }
  previewLoads.set(tile, () => hydrateCard(tile, image, rating, entry));
  previewObserver.observe(tile);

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
  function extendTrack() {
    const start = track.childElementCount;
    const batch = horizontal ? entries.slice(start, start + 24) : entries;
    track.append(...batch.map(entry => makeCard(entry, builtIn, selectEntry, removeEntry)));
  }
  extendTrack();
  header.append(heading);
  if (horizontal) {
    const controls = document.createElement("div");
    controls.className = "shelf-controls";
    const previous = makeButton("←");
    const next = makeButton("→");
    previous.setAttribute("aria-label", `Voltar em ${label}`);
    next.setAttribute("aria-label", `Avançar em ${label}`);
    previous.addEventListener("click", () => {
      if (track.scrollLeft < 2) {
        while (track.childElementCount < entries.length && track.childElementCount < 240) extendTrack();
        track.scrollTo({left:track.scrollWidth, behavior:"instant"});
      } else track.scrollBy({left:-track.clientWidth * .83});
    });
    next.addEventListener("click", () => {
      if (track.scrollLeft + track.clientWidth >= track.scrollWidth - 2 && track.childElementCount >= entries.length)
        track.scrollTo({left:0, behavior:"instant"});
      else track.scrollBy({left:track.clientWidth * .83});
    });
    controls.append(previous, next);
    const update = () => {
      if (track.childElementCount < entries.length && track.scrollWidth - track.scrollLeft <= track.clientWidth * 2) extendTrack();
      const room = track.scrollWidth - track.clientWidth;
      controls.hidden = room < 2;

    };
    shelfObserver.observe(track);
    track.addEventListener("scroll", update, { passive: true });
    track.updateControls = update;
    header.append(controls);
  }
  section.updateEntries = next => {
    entries = next;
    reconcileCards(track, next.slice(0, Math.max(24,track.childElementCount)), builtIn);
    track.updateControls?.();
  };
  section.append(header, track);
  return section;
}

const shelfObserver = new ResizeObserver(changes => changes.forEach(change => change.target.updateControls?.()));

// Keep browsing independent of the catalog and search selected in the list editor.
const libraryPages = new WeakMap();
const failedPages = new WeakMap();
function catalogPriority(catalog, page) {
  if (catalog.requiresSearch) return -1;
  if (page === "home" || page === "explore") return 0;
  const novel = /novela|soap/i.test([catalog.type, catalog.title, catalog.id].join(" "));
  if (novel) return page === "novels" ? 0 : -1;
  if (isSeriesType(catalog.type)) return page === "series" ? 0 : page === "novels" ? 1 : -1;
  return catalog.type === page ? 0 : -1;
}
function nextLibraryPage() {
  if (libraryView !== "catalog" || pageKind === "saved" || sources.size >= SOURCE_LIMIT) return null;
  let best = null, retry = null;
  for (const list of playlists.values()) {
    if (list.disabled || list.configurationRequired || list.addon?.providerOnly) continue;
    if (typeof originFilter !== "undefined" && originFilter.value && originFilter.value !== list.key) continue;
    if (!list.addon) {
      if (!list.loaded && (list.mode !== "live" || ["home","explore"].includes(pageKind))) {
        if (!failedPages.has(list)) return { list };
        retry ??= { list };
      }
      continue;
    }
    let offsets = libraryPages.get(list);
    if (!offsets) {
      offsets = new Map();
      if (!list.addon.query && list.loaded) offsets.set(list.addon.index, {
        next: list.addon.next, signature: list.addon.pageSignature,
      });
      libraryPages.set(list, offsets);
    }
    list.addon.catalogs.forEach((catalog, index) => {
      const priority = catalogPriority(catalog, pageKind);
      const offset = offsets.has(index) ? offsets.get(index).next : 0;
      if (priority < 0 || offset == null) return;
      if (failedPages.get(list)?.has(index)) {
        retry ??= { list, index, offset, offsets };
        return;
      }
      if (!best || (!offset && best.offset) || Boolean(offset) === Boolean(best.offset)
          && (priority < best.priority || priority === best.priority && offset < best.offset))
        best = { list, index, offset, offsets, priority };
    });
  }
  return best ?? (retry && { ...retry, retry:true });
}
async function loadLibraryPages(automatic = false) {
  if (activeImport && !activeImport.signal.aborted) return;
  const ticket = ++loadTicket;
  const request = activeImport = new AbortController();
  const resetButton = () => {
    moreItems.disabled = false;
    moreItems.textContent = "Tentar novamente";
  };
  request.signal.addEventListener("abort", resetButton, { once: true });
  moreItems.disabled = true;
  moreItems.textContent = "Carregando…";
  let failed = false, task;
  try {
    for (let step = 0; step < 2; step++) {
      task = nextLibraryPage();
      if (!task || (automatic && (task.retry || task.offset > 0 && items.dataset.layout === "home"))) break;
      const { list, index, offset = 0, offsets } = task;
      const url = makeSource(list.url);
      let entries, result;
      if (list.mode === "all") {
        result = await loadAddonCatalog(url, request.signal, list, index, offset, "", pageKind);
        entries = result.entries;
      } else {
        const file = list.local ? { text: await storedPlaylistFile("get", list.key) } : await loadPlaylist(url, request.signal);
        entries = parsePlaylist(file.text, file.base, list.mode);
      }
      if (ticket !== loadTicket || playlists.get(list.key) !== list || list.disabled) return;
      failedPages.get(list)?.delete(index);
      for (const entry of entries) {
        const existing = sources.get(entry.key);
        if (existing) {
          (existing.playlists ??= new Set()).add(list.key);
          if (isNovel(entry)) existing.novela = true;
          if (entry.catalogThemes) {
            existing.catalogThemes ??= new Map();
            for (const [key,label] of entry.catalogThemes) existing.catalogThemes.set(key,label);
            if (existing.catalogIds) for (const id of entry.catalogIds) existing.catalogIds.add(id);
          }
          continue;
        }
        if (sources.size >= SOURCE_LIMIT) break;
        entry.playlists = new Set([list.key]);
        if (offsets) entry.catalogOnly = true;
        sources.set(entry.key, entry);
      }
      if (offsets) {
        const { next, pageSignature: signature } = result.list.addon;
        if (list.addon.awaitingCategory && index === list.addon.index) {
          list.loaded = true;
          list.addon.awaitingCategory = false;
          list.addon.next = next;
          list.addon.pageSignature = signature;
        }
        offsets.set(index, { next: signature === offsets.get(index)?.signature ? null : next, signature });
      } else {
        if (result) Object.assign(list, result.list);
        list.loaded = !list.addon?.awaitingCategory;
      }
    }
  } catch {
    if (task && ticket === loadTicket) {
      if (!failedPages.has(task.list)) failedPages.set(task.list, new Set());
      failedPages.get(task.list).add(task.index);
      failed = true;
    }
  } finally {
    if (activeImport === request) activeImport = null;
    if (!request.signal.aborted) resetButton();
    if (ticket === loadTicket) {
      if (!automatic) listLimit += LIST_BATCH_SIZE;
      renderList(false, true);
      if (failed && !automatic) feedback("Não foi possível carregar mais itens. Tente novamente.", true);
    }
  }
}

function nextAddonPage() {
  const list = playlists.get(playlistFilter.value);
  return libraryView === "mine" && list?.addon?.next && (addonQuery() === list.addon.query || list.addon.manualSearch === addonQuery()) ? list : null;
}

function hasRefinements() {
  return refinements.some(field => field.value);
}

function resetRefinements() {
  for (const field of refinements) field.value = "";
}

const catalogCollator = new Intl.Collator(PLAYER_LOCALE, { numeric: true, sensitivity: "base" });
const catalogMetadata = new WeakMap();

function discoveryMetadata(entry) {
  let metadata = catalogMetadata.get(entry);
  if (!metadata) {
    const theme = addonText(entry.theme || entry.group || entry.genre || (entry.addon ? entry.note : ""), 160);
    const place = addonText(entry.region, 80);
    const genres = Array.isArray(entry.genres) ? entry.genres.map(genreName).filter(Boolean) : [];
    const year = Number(/^(\d{4})(?!\d)/u.exec(String(entry.year ?? ""))?.[1]) || 0;
    metadata = { theme, place, genres, year, decade: Math.floor(year / 10) * 10,
      themeKey: searchKey(theme), regionKey: searchKey(place), genreKeys: genres.map(searchKey),
      searchIndex: searchKey([entry.title, entry.note, theme, place, ...genres, year || ""].join(" ")) };
    catalogMetadata.set(entry, metadata);
  }
  return metadata;
}

function historyGenres(entry) {
  const labels = Array.isArray(entry.genres) && entry.genres.length ? entry.genres : [entry.genre];
  return [...new Set(labels.slice(0, 5).map(genreName).map(searchKey).filter(Boolean))];
}

function viewingAffinity(entries) {
  const weights = new Map();
  const seen = new Set();
  const completedSeries = new Set();
  for (const key of watched) {
    if (!key.startsWith("series:")) continue;
    try {
      const [id] = JSON.parse(key.slice(7));
      if (/^tt\d+$/u.test(id)) completedSeries.add(id);
    } catch {}
  }
  const add = (genres, weight) => {
    for (const genre of genres) weights.set(genre, (weights.get(genre) ?? 0) + weight);
  };
  for (const item of viewing.values()) {
    const addon = item.favorite && item.genres?.length ? null : resumeAddonEntry(item);
    const id = item.favorite || favoriteId(addon);
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const age = Math.max(0, Date.now() - item.updated) / 86_400_000;
    const genres = Array.isArray(item.genres) && item.genres.length ? item.genres : historyGenres(addon ?? {});
    add(genres, 3 / (1 + age / 30));
  }
  for (const entry of entries) {
    const key = movieHistoryKey(entry);
    if (!(key && watched.has(key)) && !(isSeriesType(entry.addon?.type) && completedSeries.has(entry.addon.id))) continue;
    const id = favoriteId(entry);
    if (seen.has(id)) continue;
    seen.add(id);
    add(historyGenres(entry), 1);
  }
  return { seen, score: entry => historyGenres(entry).reduce((sum, genre) => sum + (weights.get(genre) ?? 0), 0) };
}

function personalizedTitles(entries) {
  const candidates = entries.filter(entry => entry.mode === "vod" && !entry.local
    && (!entry.addon || installedAddonEntry(entry)));
  const { seen, score } = viewingAffinity(candidates);
  const ranked = candidates.flatMap(entry => {
    const id = favoriteId(entry);
    const affinity = score(entry);
    return id && affinity > 0 && !seen.has(id) ? [{ entry, id, affinity }] : [];
  });
  ranked.sort((a, b) => b.affinity - a.affinity || (b.entry.rating || 0) - (a.entry.rating || 0));
  const unique = new Map();
  for (const { id, entry } of ranked) {
    if (!unique.has(id)) unique.set(id, entry);
    if (unique.size === 12) break;
  }
  return [...unique.values()];
}

function facetChoices(values) {
  const distinct = new Map();
  for (const value of values) {
    if (value) {
      const key = searchKey(value);
      if (!distinct.has(key)) distinct.set(key, value);
    }
  }
  return [...distinct].sort((a, b) => catalogCollator.compare(a[1], b[1]));
}

function updateFacet(select, choices) {
  const selected = select.value;
  select.closest("label").hidden = !choices.length && !selected;
  select.dataset.active = String(Boolean(selected));
  if (selected && !choices.some(([value]) => value === selected)) {
    choices.push([selected, select.selectedOptions[0].textContent]);
  }
  const signature = JSON.stringify(choices);
  if (select.facetOptions === signature) return;
  const options = [select.options[0]];
  let group;
  for (const [value, label, section] of choices) {
    if (!section) options.push(option(value, label));
    else {
      if (group?.label !== section) {
        group = document.createElement("optgroup");
        group.label = section;
        options.push(group);
      }
      group.append(option(value, label));
    }
  }
  select.replaceChildren(...options);
  select.value = selected;
  select.facetOptions = signature;
}

function updateRefinements(entries) {
  const metadata = entries.map(discoveryMetadata);
  const years = [...new Set(metadata.map(data => data.year).filter(Boolean))].sort((a, b) => b - a);
  const decades = [...new Set(metadata.map(data => data.decade).filter(Boolean))].sort((a, b) => b - a);
  const themes = new Map(facetChoices(metadata.map(data => data.theme)));
  for (const item of entries) if (item.catalogThemes)
    for (const [key,label] of item.catalogThemes) themes.set(key,label);
  updateFacet(topic, [...themes].sort((a,b) => catalogCollator.compare(a[1],b[1])));
  updateFacet(genre, facetChoices(metadata.flatMap(data => data.genres)));
  updateFacet(region, facetChoices(metadata.map(data => data.place)));
  updateFacet(period, [...decades.map(year => [`d${year}`, `Década de ${year}`, "Décadas"]),
    ...years.map(year => [String(year), String(year), "Anos"])]);
  minRating.closest("label").hidden = !minRating.value && !entries.some(entry => entry.rating);
  minRating.dataset.active = String(Boolean(minRating.value));
  catalogOrder.closest("label").hidden = entries.length < 2 && !catalogOrder.value;
  catalogOrder.querySelector('[value="recent"]').disabled = !years.length;
  catalogOrder.dataset.active = String(Boolean(catalogOrder.value));
  get("library-refinements").hidden = refinements.every(field => field.closest("label").hidden);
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
  const hasMore = grid.childElementCount < available.length || Boolean(nextAddonPage() || nextLibraryPage());
  if (document.activeElement === moreItems) cards[0]?.querySelector(".catalog-entry")?.focus();
  if (hasMore) queueMicrotask(scheduleFeed);
}

const feedEnd = get("feed-end");
let feedTimer, failedEditorPage = false;
function scheduleFeed() {
  clearTimeout(feedTimer);
  const local = listFeed && listFeed.grid.childElementCount < listFeed.available.length;
  const task = nextLibraryPage();
  const editor = nextAddonPage();
  // Home uses bounded rows. Only the full collection needs subsequent pages.
  if (!local && task?.offset > 0 && items.dataset.layout === "home" && !task.retry) {
    feedEnd.hidden = moreItems.hidden = true;
    return;
  }
  const retry = !local && (task?.retry || (editor && failedEditorPage));
  feedEnd.hidden = !local && !task && !editor;
  moreItems.hidden = !retry;
  if (activeImport && !activeImport.signal.aborted) return;
  feedEnd.textContent = retry ? "Uma fonte não respondeu." : "";
  if (retry && !emptyList.hidden) emptyList.textContent = "Não há mais resultados nas fontes disponíveis.";
  if (feedEnd.hidden || retry || session || selectedAddonEntry || document.hidden) return;
  const near = feedEnd.getBoundingClientRect().top < innerHeight + 420;
  // Visit every enabled list and its first pages even when the first row fills the viewport.
  if (!near && (!task || task.offset > 0)) return;
  feedTimer = setTimeout(async () => {
    if (activeImport && !activeImport.signal.aborted) return;
    if (session || selectedAddonEntry || document.hidden) return;
    if (near && local) { appendListBatch(); scheduleFeed(); return; }
    feedEnd.textContent = "Carregando títulos…";
    if (task) await loadLibraryPages(true);
    else if (editor) {
      const cursor = editor.addon.next;
      await importRemote(makeSource(editor.url), editor.mode, editor, editor.addon.index, cursor, editor.addon.query);
      failedEditorPage = nextAddonPage() === editor && cursor === editor.addon.next;
      scheduleFeed();
    }
  }, near ? 100 : 350);
}
if ("IntersectionObserver" in window) new IntersectionObserver(scheduleFeed, {rootMargin:"420px"}).observe(feedEnd);
else window.addEventListener("scroll", scheduleFeed, {passive:true});
document.addEventListener("visibilitychange",scheduleFeed);
moreItems.addEventListener("click", () => {
  failedEditorPage = false;
  if (libraryView === "catalog") void loadLibraryPages();
  else scheduleFeed();
});

// Keep decoded images, focus and scroll offsets when another catalog page arrives.
function reconcileCards(container, entries, builtIn) {
  const tiles = new Map(Array.from(container.children, tile => [tile.sourceEntry, tile]));
  let cursor = container.firstElementChild;
  for (const entry of entries) {
    const tile = tiles.get(entry) || makeCard(entry, builtIn);
    tiles.delete(entry);
    if (tile === cursor) cursor = cursor.nextElementSibling;
    else container.insertBefore(tile, cursor);
  }
  for (const tile of tiles.values()) { previewObserver.unobserve(tile); tile.remove(); }
}

function shelfRows() {
  const unused = new Set(items.children);
  let cursor = items.firstElementChild;
  return {
    add(title, entries) {
      const current = [...unused].find(node => node.getAttribute("aria-label") === title && node.updateEntries);
      const shelf = current || makeShelf(title, entries, true, undefined, undefined, true);
      if (current) { current.updateEntries(entries); unused.delete(current); }
      if (cursor === shelf) cursor = cursor.nextElementSibling;
      else items.insertBefore(shelf, cursor);
      return current ? null : shelf;
    },
    finish() {
      for (const node of unused) {
        for (const track of node.querySelectorAll(".shelf-track")) shelfObserver.unobserve(track);
        for (const tile of node.querySelectorAll("li")) previewObserver.unobserve(tile);
        node.remove();
      }
    },
  };
}

function renderList(reset = false, incremental = false) {
  if (reset) { listLimit = LIST_BATCH_SIZE; failedEditorPage = false; }
  const builtIn = libraryView !== "mine";
  const byTheme = libraryView === "catalog" && themeToggle.getAttribute("aria-pressed") === "true";
  const chosen = builtIn ? null : playlists.get(playlistFilter.value);
  const term = searchKey(search.value.trim());
  const remotelySearched = !builtIn && chosen?.addon?.query === addonQuery();
  themeToggle.hidden = libraryView !== "catalog";
  playlistFilter.closest("label").hidden = builtIn || !playlists.size;
  get("list-info").hidden = !chosen?.url || Boolean(chosen.local);
  get("source-tools").hidden = builtIn || !chosen;
  get("refresh-list").hidden = Boolean(chosen?.configurationRequired) || !chosen?.url && !chosen?.local;
  renderAddonSetup(builtIn ? null : chosen);
  get("addon-catalog-label").hidden = builtIn || !chosen?.addon?.catalogs.length;
  if (chosen?.addon && addonCatalog.catalogs !== chosen.addon.catalogs) {
    addonCatalog.replaceChildren(...chosen.addon.catalogs.map((entry, index) => option(index, entry.title)));
    addonCatalog.catalogs = chosen.addon.catalogs;
  }
  if (chosen?.addon) addonCatalog.value = String(chosen.addon.index);
  const activeFilters = Boolean(term || hasRefinements() || filterMode !== "all");
  get("home-browse").hidden = pageKind !== "home" || !builtIn || !playlists.size && !sources.size;
  clearFilters.hidden = !activeFilters;
  const originChoices = [...playlists.values()].filter(list => !list.disabled && !list.configurationRequired && !list.addon?.providerOnly);
  if (!originChoices.some(list => list.key === originFilter.value)) originFilter.value = "";
  updateFacet(originFilter, originChoices.map(list => [list.key,list.title]));
  get("origin-label").hidden = !builtIn || !originChoices.length;
  const library = builtIn ? collectionForPage(originFilter.value) : sources.values();
  const selectedCatalog = chosen?.addon?.catalogs[chosen.addon.index];
  const catalogId = selectedCatalog && JSON.stringify([selectedCatalog.type,selectedCatalog.id]);
  const inScope = [];
  for (const entry of library) {
    if (filterMode !== "all" && entry.mode !== filterMode) continue;
    if (chosen && !entry.playlists?.has(chosen.key)) continue;
    if (chosen && (selectedCatalog && !chosen.addon.query ? !entry.catalogIds?.has(catalogId) : entry.catalogOnly)) continue;
    inScope.push(entry);
  }
  const home = pageKind === "home" && libraryView === "catalog";
  highlights = [];
  if (!activeFilters && !session && !selectedAddonEntry) {
    if (home || (!builtIn && !chosen?.addon?.query)) {
      for (const item of inScope) {
        if (item.mode === "vod" && (item.art || item.background)) highlights.push(item);
        if (highlights.length === 10) break;
      }
    }
  }
  spotlight(highlights.includes(featured) ? featured : highlights[0]);
  updateRefinements(inScope);
  const selectedPeriod = period.value;
  const selectedTopic = topic.value;
  const selectedGenre = genre.value;
  const selectedRegion = region.value;
  const candidates = builtIn && selectedTopic && pageKind !== "saved"
    ? collectionForPage(originFilter.value, selectedTopic).filter(entry => filterMode === "all" || entry.mode === filterMode)
    : inScope;
  const available = candidates.filter(entry => {
    const data = discoveryMetadata(entry);
    return (!term || remotelySearched || data.searchIndex.includes(term))
      && (!minRating.value || entry.rating >= Number(minRating.value))
      && (!selectedTopic || data.themeKey === selectedTopic || entry.catalogThemes?.has(selectedTopic))
      && (!selectedGenre || data.genreKeys.includes(selectedGenre))
      && (!selectedRegion || data.regionKey === selectedRegion)
      && (!selectedPeriod || selectedPeriod === String(data.year) || selectedPeriod === `d${data.decade}`);
  });
  if (catalogOrder.value === "rating") available.sort((a,b) => (b.rating || 0) - (a.rating || 0));
  if (catalogOrder.value === "title") available.sort((a, b) => catalogCollator.compare(a.title, b.title));
  if (catalogOrder.value === "recent") available.sort((a, b) => discoveryMetadata(b).year - discoveryMetadata(a).year
    || catalogCollator.compare(a.title, b.title));
  const hasNext = Boolean(nextAddonPage() || nextLibraryPage());
  emptyList.hidden = available.length > 0 || !builtIn && Boolean(chosen?.configurationRequired);
  const needsSources = !hasNext && !sources.size && !activeFilters && !chosen && pageKind !== "saved";
  get("empty-add").hidden = !needsSources;
  emptyList.textContent = needsSources ? (playlists.size
    ? "Abra uma lista ou um complemento para carregar seus títulos."
    : "Adicione uma lista M3U ou um complemento para começar.")
    : chosen?.addon?.providerOnly ? "Este complemento oferece fontes. Abra um título em outro catálogo para consultá-lo."
    : chosen?.addon?.catalogs[chosen.addon.index]?.requiresSearch && !term ? "Digite o nome de um título para buscar neste catálogo."
    : hasNext ? "Consultando as listas disponíveis…"
    : activeFilters || builtIn ? "Nenhum item encontrado. Ajuste a busca ou limpe os filtros."
    : chosen?.addon ? "Este catálogo ainda não tem itens. Escolha outro catálogo ou atualize a lista."
    : chosen?.url ? "Carregue esta lista para ver os canais disponíveis."
    : "Importe uma lista M3U, adicione um complemento ou abra um vídeo.";
  if (!available.length && !activeFilters && pageKind === "saved")
    emptyList.textContent = "Use + para guardar um título. Os favoritos deste perfil aparecem quando o catálogo está carregado.";
  const labels = refinements.filter(field => field.value).map(field => field.selectedOptions[0]?.textContent);
  if (filterMode !== "all") labels.unshift(filterMode === "live" ? "Ao vivo" : "Sob demanda");
  if (byTheme) labels.unshift("Por temas");
  get("toggle-filters").querySelector("span").textContent = labels.length ? "Filtros · " + labels.length : "Filtros";
  get("toggle-filters").title = labels.join(" · ") || "Filtrar e ordenar";
  clearFilters.hidden = !activeFilters && !byTheme;
  const resultCount = get("catalog-results");
  const amount = available.length === 1 ? "1 resultado" : `${available.length} resultados`;
  const countText = available.length || activeFilters ? amount + (hasNext ? " nos itens carregados" : "") : "";
  resultCount.textContent = [countText, ...labels].filter(Boolean).join("  ·  ");
  resultCount.parentElement.hidden = home && !activeFilters && !byTheme;
  const layout = !activeFilters && home && !byTheme ? "home" : byTheme ? "topics" : "grid";
  const reuse = incremental && items.dataset.layout === layout;
  items.dataset.layout = layout;
  if (!reuse || !available.length) {
    for (const track of items.querySelectorAll(".shelf-track")) shelfObserver.unobserve(track);
    for (const tile of items.querySelectorAll("li")) previewObserver.unobserve(tile);
    items.replaceChildren();
    listFeed = null;
  }
  renderResume();
  queueMicrotask(scheduleFeed);
  if (!available.length && !hasNext) return;
  if (!activeFilters && home && !byTheme) {
    const rows = shelfRows();
    displayHome(available, rows);
    rows.finish();

    return;
  }
  if (byTheme) {

    const groups = new Map();
    for (const entry of available) {
      const label = discoveryMetadata(entry).theme || "Outros";
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(entry);
    }
    const rows = shelfRows();
    for (const [label, entries] of groups) rows.add(label, entries);
    rows.finish();
    return;
  }
  if (reuse && listFeed && listFeed.builtIn === builtIn) {
    listFeed.available = available;
    reconcileCards(listFeed.grid, available.slice(0,listLimit), builtIn);
    return;
  }
  const grid = document.createElement("ul");
  grid.className = "shelf-grid";
  items.append(grid);
  listFeed = { grid, available, builtIn };
  if (available.length) appendListBatch(listLimit);

}

function detach() {
  const old = session;
  get("local-conversion").hidden = true;
  loading(old);
  if (tvDialog.open) tvDialog.close();
  cancelTvSearch();
  skipIntro.hidden = true;
  cancelNextEpisode(old);
  rememberPosition(old, true);
  session = null;
  if (old) {
    old.events.abort();
    clearTimeout(old.stall);
    clearTimeout(old.startup);
    clearTimeout(old.retry);
    old.hls?.destroy();
    if (old.entry.hls && globalThis.chrome?.webview) transportBridge()?.postMessage({ brisaTransport: "hlsstop" });
    old.dash?.destroy();
    old.transport?.destroy();
    if (old.captionUrl) URL.revokeObjectURL(old.captionUrl);
    old.captionTrack?.remove();
  }
  video.pause();
  video.removeAttribute("src");
  video.load();
}

function cancelRemoteTvConversion() {
  const job = remoteTvConversion;
  if (!job) return;
  job.controller?.abort();
  if (job.running) transportBridge()?.postMessage({ brisaTransport: "convertstop", id: job.id });
  remoteTvConversion = null;
}

function stop() {
  cancelRemoteTvConversion();
  if (fullscreenElement()) void toggleFullscreen();
  detach();
  clearAddonSelection();
  video.hidden = true;
  screen.hidden = true;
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
  // The paused desktop preview can lose its own connection while DLNA keeps playing.
  if (tvRequest?.playing && tvRequest.state === state) return;
  clearStall(state);
  clearTimeout(state.startup);
  clearTimeout(state.videoFrameCheck);
  cancelNextEpisode(state);
  skipIntro.hidden = true;
  state.failed = true;
  const http = /HTTP (\d{3})\b/u.exec(message)?.[1];
  const cause = http ? "Falha na reprodução (HTTP " + http + ")."
    : /decodific|codec/iu.test(message) ? "Formato ou codec incompatível."
    : /demorou/iu.test(message) ? "Tempo esgotado durante a reprodução." : "Falha na reprodução.";
  recordVideoResult(state.entry.providerList, cause);
  state.stopMp4?.();
  state.stopConversion?.();
  state.stopRemoteTranscode?.();
  if (state.entry.file && !get("local-conversion").hidden) {
    get("local-conversion").open = true;
    get("local-remux").disabled = get("local-transcode").disabled = false;
  }
  state.hls?.stopLoad();
  state.transport?.unload();
  video.pause();
  const currentTime = state.incomplete ? state.position : video.currentTime || state.position;
  state.position = state.entry.mode === "vod" ? currentTime : 0;
  if (state.automaticSources && addonStreamRequest === state.automaticSources.request) {
    const queue = state.automaticSources;
    while (queue.choices[queue.index + 1]?.rejected) queue.index++;
    const next = queue.choices[queue.index + 1];
    if (next) {
      queue.index++;
      playAddonSource(next, queue, state.position);
      return;
    }
    sourceOptions.open = true;
    addonStatus.textContent = "As fontes automáticas falharam. Tente novamente ou selecione uma fonte.";
    transient = false;
  }
  refreshPlaybackButtons();
  const maxRetries = state.entry.mode === "live" ? 1 : RETRY_DELAY.length;
  const wait = transient && state.attempt < maxRetries && RETRY_DELAY[state.attempt];
  if (wait) {
    loading(state, "Reconectando…");
    status(`Reconectando… tentativa ${state.attempt + 1} de ${maxRetries}.`);
    state.retry = setTimeout(() => {
      if (session === state) {
        start(state.entry, state.position, state.attempt + 1, true, state.fromRoom, state.hlsFallbackError);
      }
    }, wait);
    return;
  }
  loading(state);
  status(message, true);
  if (state.entry.officialPage) {
    const official = get("open-official-media");
    official.href = state.entry.officialPage;
    official.hidden = false;
  }
  iconLabel(retryButton, state.entry.reloadAddonSource ? "Buscar fonte novamente" : "Tentar novamente");
  retryButton.hidden = false;
}

function clearStall(state) {
  clearTimeout(state.stall);
  state.stall = undefined;
}

function armStall(state, delay) {
  if (state.stall || state.failed) return;
  state.stall = setTimeout(() => {
    state.stall = undefined;
    if (session !== state) return;
    if (!state.qualityRecovered && state.hls && !state.hls.autoLevelEnabled) {
      state.qualityRecovered = true;
      state.hls.currentLevel = -1;
      quality.value = "-1";
      status("Ajustando a qualidade pela conexão…");
      armStall(state, 8000);
      return;
    }
    const message = state.started ? "A fonte parou de enviar dados."
      : "A fonte demorou demais para iniciar.";
    const startupError = !state.started && state.hlsFallbackError;
    fail(state, startupError || `${message} Tente novamente ou escolha outra fonte.`, state.started && !state.entry.local);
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
  if (session !== state || state.failed || state.converting) return;
  armStall(state, 25_000);
  video.play().catch(error => {
    if (session !== state || state.failed || error.name !== "NotAllowedError") return;
    clearStall(state);
    clearTimeout(state.startup);
    loading(state);
    status("Pressione Play para iniciar.");
  });
}

function isolatedVideoFailure(result) {
  const code = result?.status;
  if (result?.error === "http" && Number.isInteger(code) && code >= 300 && code <= 599)
    return MEDIA_ACCESS_ERRORS.get(code) || "O servidor do vídeo respondeu HTTP " + code + ".";
  switch (result?.error) {
    case "unsupported": return "A origem não enviou um vídeo HTTP compatível com este aparelho.";
    case "blocked": return "O destino do vídeo HTTP não passou na verificação de rede.";
    case "invalid": return "A origem enviou uma resposta HTTP inválida para o vídeo.";
    case "timeout": return "O servidor do vídeo HTTP demorou demais para responder.";
    case "network": return "A conexão com o servidor do vídeo HTTP falhou.";
    default: return "Não foi possível preparar a reprodução isolada do vídeo HTTP.";
  }
}

// Only the desktop relay can establish the actual container and byte-range support.
// Reorder the unplayed tail once, without retaining its short-lived loopback URL.
function deferIsolatedVideo(state, format) {
  const queue = state.automaticSources;
  if (!queue || queue.request !== addonStreamRequest) return false;
  const current = queue.choices[queue.index];
  if (current.checkedFormat) return false;
  current.checkedFormat = true;
  current.rank = state.seekable ? addonStreamRank(state.entry, current.hint, format) ?? -1 : -100_000;
  const pending = queue.choices.slice(queue.index).sort((a, b) => b.rank - a.rank);
  if (pending[0] === current) return false;
  queue.choices.splice(queue.index, pending.length, ...pending);
  playAddonSource(pending[0], queue, state.position);
  return true;
}

async function startRemoteCompatibilityConversion(state, autoplay) {
  const bridge = globalThis.chrome?.webview;
  const source = makeSource(state.entry.url);
  if (!bridge || state.remoteTranscodeAttempted) return Boolean(state.remoteTranscodeAttempted);
  if (state.fromRoom || state.entry.mode !== "vod" || state.entry.local || state.entry.hls || state.entry.dash
      || !source || source.protocol !== "https:") return false;

  state.remoteTranscodeAttempted = true;
  state.remoteTranscodePosition = Math.max(0, Number(video.currentTime) || state.position || 0);
  state.stopMp4?.();
  state.stopMp4 = undefined;
  const id = crypto.getRandomValues(new Uint32Array(1))[0];
  const token = tvSecret();
  const stop = () => bridge.postMessage({ brisaTransport: "convertstop", id });
  state.stopRemoteTranscode = stop;
  state.events.signal.addEventListener("abort", stop, { once: true });
  const signal = AbortSignal.any([state.events.signal, AbortSignal.timeout(2 * 60 * 60 * 1000)]);
  const errors = {
    busy: "Outra conversão já está em andamento.",
    missing: "A conversão automática precisa do FFmpeg instalado e disponível no PATH do Brisa.",
    unsupported: "Esta fonte exige autenticação especial ou não é um arquivo HTTPS progressivo compatível.",
    invalid: "A fonte não entregou um vídeo válido ou não aceita leitura por intervalos.",
    network: "Não foi possível baixar a fonte para conversão. Verifique a conexão.",
    timeout: "O download ou a conversão excedeu o tempo permitido.",
    transcode: "O FFmpeg não conseguiu converter este vídeo para H.264/AAC.",
    limit: "O arquivo excede o limite permitido para conversão.",
    disk: "Não foi possível preparar o vídeo convertido no disco.",
    relay: "Não foi possível disponibilizar o vídeo convertido."
  };

  try {
    video.pause();
    video.removeAttribute("src");
    video.load();
    loading(state, "Preparando vídeo compatível…");
    status("O codec original não é compatível. Preparando uma versão H.264/AAC; mantenha o Brisa aberto.");
    bridge.postMessage({ brisaTransport: "convertremote", id, token, url: source.href, transcode: true });

    while (session === state && !state.failed && !signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const response = await fetch("/player-convert?id=" + id, {
        signal, cache: "no-store", credentials: "omit", redirect: "error"
      });
      if (!response.ok) throw Error("worker");
      const result = await response.json();
      if (session !== state || state.failed) return true;
      if (result === null) continue;
      if (Number.isFinite(result.download) && Number.isFinite(result.total) && result.total > 0) {
        const percent = Math.min(100, Math.floor(result.download / result.total * 100));
        loading(state, "Baixando vídeo para conversão… " + percent + "%");
        status("Preparando compatibilidade de vídeo… " + percent + "%");
        continue;
      }
      if (result.running) {
        loading(state, "Convertendo para H.264/AAC…");
        status("Convertendo o vídeo para um formato compatível…");
        continue;
      }
      if (typeof result.address === "string") {
        const route = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/([0-9a-f]{48})\.mp4$/u.exec(result.address);
        if (!route || Number(route[1]) > 65535 || route[2] !== token) throw Error("route");
        state.stopMp4?.();
        state.stopMp4 = undefined;
        state.remoteTranscoded = true;
        state.seekable = true;
        state.mp4Ready = true;
        video.src = result.address;
        refreshCastButton();
        if (autoplay) beginPlayback(state);
        return true;
      }
      throw Error(errors[result.error] || "Não foi possível converter esta fonte.");
    }
    if (signal.aborted && !state.events.signal.aborted && session === state && !state.failed)
      throw Error("A conversão excedeu o tempo permitido.");
    return true;
  } catch (error) {
    if (session === state && !state.failed && !state.events.signal.aborted) {
      state.remoteTranscodeError = error.message === "worker" ? "O serviço local de conversão não respondeu."
        : error.message || "Não foi possível preparar uma versão compatível deste vídeo.";
      fail(state, state.remoteTranscodeError, false);
    }
    return true;
  } finally {
    if (!state.remoteTranscoded) {
      stop();
      state.events.signal.removeEventListener("abort", stop);
      if (state.stopRemoteTranscode === stop) state.stopRemoteTranscode = undefined;
    }
  }
}

async function startIsolatedVideo(state, autoplay) {
  const bridge = transportBridge();
  const id = ++mp4Serial;
  const signal = state.events.signal;
  const token = tvSecret();
  const timeout = AbortSignal.timeout(20_000);
  const pollSignal = eitherSignal(signal, timeout);
  state.stopMp4 = () => bridge.postMessage({brisaTransport:"mp4stop", id});
  signal.addEventListener("abort", state.stopMp4, {once:true});
  try {
    bridge.postMessage({brisaTransport:"mp4", id, token, url:state.entry.httpVideo.url});
    while (session === state && !state.failed && !pollSignal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 120));
      if (signal.aborted || state.failed) return;
      const reply = await fetch("/player-mp4?id=" + id, {signal:pollSignal, cache:"no-store", credentials:"omit", redirect:"error"});
      if (!reply.ok) break;
      const result = await reply.json();
      if (session !== state || state.failed) return;
      if (result === null) continue;
      const address = typeof result === "string" ? result : result?.seekable === false && result.address;
      const route = typeof address === "string" && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/([0-9a-f]{48})\.(mp4|webm|mkv)$/u.exec(address);
      if (!route || Number(route[1]) > 65535 || route[2] !== token || result?.error) {
        fail(state, isolatedVideoFailure(result), false);
        return;
      }
      state.seekable = typeof result === "string";
      if (deferIsolatedVideo(state, route[3])) return;
      state.mp4Ready = state.seekable && route[3] === "mp4";
      if (!state.seekable) {
        httpVideoOptions.querySelector("p").textContent += " Nesta fonte, você pode avançar ou voltar dentro do trecho disponível.";
        refreshSeek();
      }
      video.src = address;
      if (state.entry.caption) addCaption(state, state.entry.caption);
      if (autoplay) beginPlayback(state);
      return;
    }
  } catch {
    if (signal.aborted) return;
  }
  fail(state, isolatedVideoFailure(timeout.aborted ? {error:"timeout"} : null), false);
}

function start(entry, position, attempt = 0, autoplay = true, fromRoom = false, hlsFallbackError = "", automaticSources = null, conversion = "") {
  cancelRemoteTvConversion();
  detach();
  if (!entry.mediaInfo) clearAddonSelection();
  const key = fromRoom ? null : historyKey(entry);
  position ??= viewing.get(key)?.position ?? 0;
  const state = { entry, attempt, position, historyKey: key, restoring: position > 0, fromRoom, hlsFallbackError,
    automaticSources, isolated: !fromRoom && Boolean(entry.httpVideo), events: new AbortController() };
  session = state;
  const compatibility = get("local-conversion");
  compatibility.hidden = !(entry.local && entry.file && !entry.audio && globalThis.chrome?.webview && !fromRoom);
  state.converting = !compatibility.hidden && Boolean(conversion);
  compatibility.open = state.converting;
  get("local-remux").disabled = get("local-transcode").disabled = state.converting;
  get("local-original").hidden = !state.converting;
  httpVideoOptions.hidden = !state.isolated;
  if (state.isolated) httpVideoOptions.querySelector("p").textContent = "Vídeo HTTP isolado. A conexão com o provedor não é criptografada.";
  if (autoplay) loading(state, automaticSources?.index ? "Tentando outra fonte…" : "Carregando vídeo…");
  video.disableRemotePlayback = true;
  if (automaticSources) {
    state.startup = setTimeout(() => fail(state, "A fonte demorou demais para iniciar.", false), state.isolated ? 25000 : ADDON_START_TIMEOUT);
  }
  refreshPlaybackButtons();
  playingTitle.textContent = entry.title;
  artworkStage.hidden = true;
  mediaActions.hidden = false;
  closePreview.hidden = true;
  const credit = get("playing-credit");
  credit.textContent = entry.note ?? "";
  credit.hidden = !entry.note || Boolean(entry.mediaInfo);
  get("screen").hidden = false;
  const official = get("open-official-media");
  official.hidden = true;
  official.removeAttribute("href");
  audioCover.hidden = !entry.audio;
  setArtwork(audioCover.querySelector("img"), entry.art);
  video.hidden = false;
  get("media-settings").open = false;
  retryButton.hidden = true;
  stopButton.hidden = false;
  audioLabel.hidden = true;
  subtitleLabel.hidden = true;
  subtitleSelect.replaceChildren();
  qualityLabel.hidden = true;
  resolution.hidden = true;
  get("open-subtitles").hidden = false;
  feedback("");
  status(attempt ? "Restabelecendo a reprodução…" : entry.upgraded ? "Verificando se a origem oferece HTTPS…" : "Carregando…");
  if (!fromRoom) window.dispatchEvent(new CustomEvent("brisa-play-local-source", { detail: entry.url }));
  renderList();
  const on = (event, callback) => video.addEventListener(event, callback, { signal: state.events.signal });

  on("durationchange", () => {
    if (state.metadataLoaded) rejectIncompleteVideo(state);
  });
  on("loadedmetadata", () => {
    if (rejectIncompleteVideo(state)) return;
    state.metadataLoaded = true;
    const resumePosition = Number.isFinite(state.remoteTranscodePosition)
      ? state.remoteTranscodePosition : position;
    if (entry.mode === "vod" && resumePosition > 0 && state.seekable !== false) {
      video.currentTime = Math.min(resumePosition, Number.isFinite(video.duration) ? video.duration : resumePosition);
    }
    state.remoteTranscodePosition = undefined;
    state.restoring = false;
    refreshCastButton();
    refreshEpisodeButtons();
    showResolution();
    // Hide artwork as soon as the media element has actual video dimensions.
    if (video.videoWidth > 0 && video.videoHeight > 0) audioCover.hidden = true;
    displaySubtitles(state);
    if (!state.hls && video.audioTracks?.length > 1) {
      trackSelect.replaceChildren(...Array.from(video.audioTracks, (track, index) =>
        option(index, (track.label || track.language || `Faixa ${index + 1}`).slice(0, 80))));
      trackSelect.value = String(Array.from(video.audioTracks).findIndex(track => track.enabled));
      audioLabel.hidden = false;
    }
  });
  on("resize", () => {
    showResolution();
    audioCover.hidden = Boolean(video.videoWidth);
    refreshCastButton();
  });
  on("playing", () => {
    if (rejectIncompleteVideo(state)) return;
    loading(state);
    if (state.failed) return;
    clearStall(state);
    clearTimeout(state.startup);
    if (!state.started && automaticSources && entry.mode === "vod" && !entry.audio && !video.videoWidth
        && !state.isolated && /\.(mp4|m4v|webm|mkv)$/iu.test(new URL(entry.url).pathname)) {
      fail(state, "O aparelho não conseguiu decodificar a faixa de vídeo.", false);
      return;
    }
    if (!state.started) recordVideoResult(entry.providerList, state.seekable === false
      ? "Reprodução iniciada com busca limitada ao trecho disponível." : "Reprodução iniciada.");
    state.started = true;
    // "playing" may be audio-only. Require actual decoded video dimensions for
    // automatic VOD sources, then reject this candidate so the queue can advance.
    if ((automaticSources || state.isolated) && entry.mode === "vod" && !entry.audio) {
      clearTimeout(state.videoFrameCheck);
      state.videoFrameCheck = setTimeout(() => {
        if (session === state && !state.failed
            && (!video.videoWidth || !video.videoHeight)) {
          if (state.isolated) {
            void startRemoteCompatibilityConversion(state, autoplay).then(started => {
              if (!started && session === state && !state.failed)
                fail(state, "A fonte iniciou sem vídeo decodificável e a conversão não está disponível neste dispositivo.", false);
            });
          } else {
            fail(state, "A fonte iniciou somente áudio, sem quadro de vídeo decodificado.", false);
          }
        } else if (session === state && video.videoWidth > 0 && video.videoHeight > 0) {
          audioCover.hidden = true;
        }
      }, 6000);
    }
    const episode = state.entry.mediaInfo?.episodeContext;
    if (episode?.tvKey && !tvDialog.open && !tvRequest) {
      const key = episode.tvKey;
      delete episode.tvKey;
      refreshCastButton();
      if (!castVideo.hidden) {
        video.pause();
        startTvSearch(key);
      }
    }
    if (automaticSources) addonStatus.textContent = "";
    status(entry.mode === "live" ? "Ao vivo" : state.seekable === false ? "Sob demanda · Busca limitada ao trecho disponível" : "Sob demanda");
  });
  on("timeupdate", () => {
    if (rejectIncompleteVideo(state)) return;
    rememberPosition(state);
    updateEpisodePrompts(state);
  });
  on("seeking", () => updateEpisodePrompts(state));
  on("seeked", () => rememberPosition(state, true));
  on("play", () => {
    armStall(state, state.started ? 14_000 : 25_000);
  });
  on("waiting", () => {
    if (video.paused || state.failed) return;
    loading(state, "Carregando vídeo…");
    status("Carregando mais vídeo…");
    if (state.started) armStall(state, 14_000);
  });
  on("pause", () => {
    if (!state.failed) loading(state);
    rememberPosition(state, true);
    clearStall(state);
    if (!video.ended && state.nextEpisodeTimer) cancelNextEpisode(state);
    if (!state.failed && !video.ended && video.currentTime > 0) status("Pausado");
  });
  on("ended", () => {
    if (rejectIncompleteVideo(state)) return;
    loading(state);
    rememberPosition(state, true);
    if (entry.mode === "live") fail(state, "O sinal ao vivo terminou ou foi interrompido.", true);
    else {
      status("Vídeo concluído.");
      scheduleNextEpisode(state);
    }
  });
  on("error", async () => {
    const code = video.error?.code;
    if (!code || code === MediaError.MEDIA_ERR_ABORTED) return;
    if (!compatibility.hidden && [MediaError.MEDIA_ERR_DECODE, MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED].includes(code)) {
      fail(state, conversion === "transcode" ? "O aparelho não conseguiu reproduzir o MP4 convertido."
        : "Formato ou codec incompatível. Tente converter este vídeo para H.264 e AAC.", false);
      return;
    }
    if (entry.local && code === MediaError.MEDIA_ERR_DECODE) {
      fail(state, "O Brisa não conseguiu decodificar este arquivo de vídeo.", false);
      return;
    }
    if (state.hls || state.dash || state.transport) return;
    if (entry.officialPage) {
      fail(state, "Não foi possível abrir o sinal da Pluto TV neste player. Abra o canal no site oficial.", false);
      return;
    }
    if (tvRequest?.playing && tvRequest.state === state) return;
    if (state.isolated) {
      if ([MediaError.MEDIA_ERR_DECODE, MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED].includes(code)
          && !state.remoteTranscoded && await startRemoteCompatibilityConversion(state, autoplay)) return;
      fail(state, code === MediaError.MEDIA_ERR_NETWORK ? "A conexão com o vídeo HTTP foi interrompida."
        : "O aparelho não conseguiu decodificar o formato ou os codecs do vídeo HTTP.", false);
      return;
    }
    if (state.checkedDirect) return;
    state.checkedDirect = true;
    if (automaticSources && code === MediaError.MEDIA_ERR_DECODE) {
      fail(state, "O aparelho não conseguiu decodificar o vídeo desta fonte.", false);
      return;
    }
    const result = entry.local ? null : await probeMedia(entry.url, state.events.signal);
    if (session !== state || state.failed) return;
    if (result?.code) {
      fail(state, MEDIA_ACCESS_ERRORS.get(result.code) ?? `O servidor da mídia respondeu HTTP ${result.code}.`,
        result.code >= 500 && result.code !== 501 && (!hlsFallbackError || state.started));
      return;
    }
    if (automaticSources && code === MediaError.MEDIA_ERR_NETWORK) {
      fail(state, "A conexão com esta fonte falhou. O servidor pode estar indisponível ou apresentar um certificado HTTPS inválido.", false);
      return;
    }
    if (hlsFallbackError && !state.started) {
      fail(state, hlsFallbackError, false);
      return;
    }
    if (!entry.local && !entry.hls && !state.metadataLoaded && code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
      const flags = revealedFormat(result?.type, entry);
      if (flags) {
        start({ ...entry, ...flags }, state.position, state.attempt, autoplay, fromRoom, "", automaticSources);
        return;
      }
    }
    if (entry.upgraded) {
      fail(state, "A fonte HTTP não entregou mídia pelo endereço HTTPS equivalente.", false);
      return;
    }
    if (code === MediaError.MEDIA_ERR_DECODE) {
      fail(state, "Os codecs da mídia não foram decodificados neste aparelho. Escolha outra fonte ou versão do arquivo.", false);
    } else if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
      const type = result?.type;
      const message = type?.startsWith("text/html")
        ? "O endereço aponta para uma página. Use o link direto da mídia ou abra a página do provedor."
        : type ? `O formato da fonte (${type}) não é compatível com este aparelho. Escolha outra fonte.`
          : "O aparelho não reconheceu a fonte de mídia. O servidor pode ter bloqueado a leitura ou enviado um formato incompatível.";
      fail(state, message, false);
    } else {
      fail(state, "A mídia perdeu a conexão.", !entry.local);
    }
  });

  if (state.converting) {
    void convertLocalFile(state, conversion, autoplay);
    return;
  }
  if (state.isolated) {
    status("Preparando vídeo HTTP isolado…");
    void startIsolatedVideo(state, autoplay);
    return;
  }
  if (entry.dash) {
    void startDash(state, autoplay);
    return;
  }
  if (entry.transport) {
    void startTransport(state, autoplay);
    return;
  }
  if (entry.hls && entry.proxyHeaders && !globalThis.Hls?.isSupported()) {
    fail(state, "Esta fonte HLS exige cabeçalhos de autenticação que o leitor nativo deste aparelho não permite enviar.", false);
    return;
  }
  if (globalThis.chrome?.webview && entry.hls && !globalThis.Hls?.isSupported()) {
    fail(state, "O leitor HLS deste aparelho não conseguiu abrir a fonte HTTP.", false);
    return;
  }
  if (entry.hls && !hlsFallbackError && globalThis.Hls?.isSupported()
      && (entry.nativeHls || globalThis.chrome?.webview || !video.canPlayType("application/vnd.apple.mpegurl"))) {
    const { Events, ErrorTypes } = Hls;
    const live = entry.mode === "live";
    // VOD providers also use rotating CDNs and transiently unavailable
    // segment hosts. A bounded retry budget prevents one dropped request from
    // aborting the entire episode, without leaving playback stuck indefinitely.
    const retry = {
      maxNumRetry: live ? 3 : 2,
      retryDelayMs: 1_000,
      maxRetryDelayMs: live ? 5_000 : 3_000,
      backoff: "exponential",
    };
    const retryPolicy = { timeoutRetry: retry, errorRetry: retry };
    const hls = new Hls({
      lowLatencyMode: false,
      maxBufferLength: live ? 45 : 30,
      liveSyncDurationCount: 4,
      backBufferLength: 25,
      manifestLoadPolicy: { default: {
        maxTimeToFirstByteMs: 12_000, maxLoadTimeMs: 15_000, ...retryPolicy,
      } },
      playlistLoadPolicy: { default: {
        maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 14_000, ...retryPolicy,
      } },
      fragLoadPolicy: { default: {
        maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 18_000, ...retryPolicy,
      } },
      ...(globalThis.chrome?.webview ? { loader: nativeHlsLoader(entry.url, entry.proxyHeaders) } : {}),
      xhrSetup(xhr, url) {
        let resource;
        try {
          const candidate = new URL(url, entry.url);
          resource = candidate.origin === location.origin && candidate.pathname === "/media-relay"
            ? candidate : makeSource(url, entry.url);
        } catch {}
        if (!resource) throw new Error("Endereço de mídia não permitido.");
        const root = new URL(entry.url);
        if (entry.proxyHeaders && resource.origin === root.origin) {
          for (const [name, value] of Object.entries(entry.proxyHeaders)) xhr.setRequestHeader(name, value);
        }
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
    hls.on(Events.ERROR, async (_event, error) => {
      if (!error.fatal || session !== state || state.failed) return;
      if (error.details && error.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
        fail(state, "Esta playlist HLS não tem faixas com codecs compatíveis com o aparelho.", false);
        return;
      }
      if (error.type === ErrorTypes.MEDIA_ERROR && !state.mediaRecovered) {
        state.mediaRecovered = true;
        status("Restabelecendo o áudio e o vídeo…");
        hls.recoverMediaError();
        armStall(state, 14_000);
        return;
      }
      const responseCode = Number(error.response?.code || error.networkDetails?.status);
      let code = responseCode >= 300 ? responseCode : 0;
      const { ErrorDetails } = Hls;
      const manifestError = [ErrorDetails.MANIFEST_LOAD_ERROR, ErrorDetails.MANIFEST_LOAD_TIMEOUT].includes(error.details);
      if (!code && manifestError && !entry.nativeHls && error.details !== ErrorDetails.MANIFEST_LOAD_TIMEOUT) {
        const result = await probeMedia(entry.url, state.events.signal);
        if (session !== state || state.failed) return;
        code = result?.code ?? 0;
      }
      const accessError = MEDIA_ACCESS_ERRORS.get(code);
      const bridgeError = globalThis.chrome?.webview && new Map([
        [413, "Um recurso HLS excedeu o limite de tamanho aceito pelo transporte nativo."],
        [422, "O endereço HLS foi bloqueado pela validação de segurança ou pelos cabeçalhos."],
        [424, "O servidor enviou um redirecionamento HLS inválido ou inseguro."],
        [504, "A playlist ou um segmento demorou demais para responder."],
        [520, "O transporte nativo não conseguiu conectar ao servidor HLS."],
      ]).get(code);
      const detail = String(error.details || "");
      const stage = manifestError || detail.includes("LEVEL_") ? "a playlist HLS"
        : detail.includes("FRAG_") ? "um segmento de vídeo"
          : detail.includes("KEY_") ? "a chave de criptografia HLS"
            : detail.includes("AUDIO_TRACK") ? "a faixa de áudio"
              : detail.includes("SUBTITLE") ? "a faixa de legendas" : "parte da transmissão HLS";
      const timedOut = [ErrorDetails.MANIFEST_LOAD_TIMEOUT, ErrorDetails.LEVEL_LOAD_TIMEOUT,
        ErrorDetails.FRAG_LOAD_TIMEOUT].includes(error.details);
      const invalidPlaylist = [ErrorDetails.MANIFEST_PARSING_ERROR, ErrorDetails.LEVEL_PARSING_ERROR,
        ErrorDetails.LEVEL_EMPTY_ERROR].includes(error.details);
      const message = !code
        ? entry.officialPage
          ? "A Pluto TV restringe este sinal na reprodução incorporada. Abra o canal no site oficial."
          : timedOut ? `A origem demorou demais para enviar ${stage} (timeout).`
            : invalidPlaylist ? "A origem não enviou uma playlist HLS válida."
              : globalThis.chrome?.webview ? `O transporte nativo não conseguiu obter ${stage} da fonte.`
                : `O navegador não conseguiu acessar ${stage}. A origem pode ter bloqueado a requisição, falhado na rede ou recusado o acesso entre domínios.`
        : `Não foi possível reproduzir ${stage} (HTTP ${code}).`;
      if (!code && manifestError && !globalThis.chrome?.webview && !entry.nativeHls && !entry.upgraded
          && video.canPlayType("application/vnd.apple.mpegurl")) {
        start(entry, state.position, state.attempt, autoplay, fromRoom, message, automaticSources);
        return;
      }
      fail(state, bridgeError || accessError || (entry.upgraded && !code
        ? "A origem HTTP não entregou uma playlist HLS por HTTPS." : message),
        error.type === ErrorTypes.NETWORK_ERROR && !entry.upgraded && !entry.officialPage
          && (code >= 500 && code !== 501 || !code && state.started));
    });
    hls.loadSource(entry.url);
    hls.attachMedia(video);
  } else {
    video.src = entry.url;
  }
  if (entry.caption) addCaption(state, entry.caption);

  if (autoplay) beginPlayback(state);
}

function nativeHlsLoader(root, proxyHeaders = {}) {
  const bridge = transportBridge();
  const DefaultLoader = Hls.DefaultConfig.loader;
  const rootOrigin = new URL(root).origin;
  bridge.postMessage({ brisaTransport: "hlsstart", url: root });
  return class {
    constructor(config) {
      this.regular = new DefaultLoader(config);
      this.stats = this.regular.stats;
    }

    load(context, config, callbacks) {
      this.context = context;
      const url = makeSource(context.url, root, true);
      if (!url) {
        queueMicrotask(() => callbacks.onError({ code: 422, text: "Endereço de recurso HLS inválido ou não permitido." }, context, null, this.stats));
        return;
      }
      const headers = {};
      for (const [name, value] of Object.entries(proxyHeaders ?? {})) {
        if (typeof name !== "string" || typeof value !== "string" || name.length > 64 || value.length > 4096) continue;
        const lower = name.toLowerCase();
        if (["authorization", "cookie", "proxy-authorization"].includes(lower) && url.origin !== rootOrigin) continue;
        headers[name] = value;
      }
      const request = new AbortController();
      this.request = request;
      const id = crypto.getRandomValues(new Uint32Array(1))[0];
      const range = Number.isSafeInteger(context.rangeStart) && Number.isSafeInteger(context.rangeEnd)
        && context.rangeEnd > context.rangeStart ? [context.rangeStart, context.rangeEnd - 1] : undefined;
      this.stats.loading.start = performance.now();
      this.id = id;
      bridge.postMessage({ brisaTransport: "hlsload", id, url: url.href,
        ...(range && { range }), ...(Object.keys(headers).length && { headers }) });
      void this.receive(id, url, context, config, callbacks, request);
    }

    async receive(id, url, context, config, callbacks, request) {
      const chunks = [];
      const stat = this.stats;
      const deadline = AbortSignal.timeout(Math.min(config.timeout || 28_000, 30_000));
      const signal = eitherSignal(request.signal, deadline);
      let code = 0;
      try {
        while (!signal.aborted) {
          const reply = await fetch(`/player-hls?id=${id}`, { credentials: "omit", cache: "no-store", signal });
          if (reply.status === 204) {
            await new Promise(resolve => setTimeout(resolve, 35));
            continue;
          }
          if (reply.status === 205) {
            const bytes = new Uint8Array(stat.loaded);
            let position = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, position);
              position += chunk.byteLength;
            }
            stat.total = stat.loaded;
            stat.loading.end = performance.now();
            const data = context.responseType === "arraybuffer" ? bytes.buffer : new TextDecoder().decode(bytes);
            const resolved = makeSource(reply.headers.get("X-Brisa-Hls-Url"), url, true);
            this.close(id);
            callbacks.onSuccess({ data, url: resolved?.href ?? url.href, code: 200 }, stat, context, null);
            return;
          }
          if (reply.status !== 200) { code = reply.status; break; }
          const data = new Uint8Array(await reply.arrayBuffer());
          if (!stat.loading.first) stat.loading.first = performance.now();
          stat.loaded += data.byteLength;
          if (stat.loaded > 12 * 1024 * 1024) { code = 413; break; }
          chunks.push(data);
        }
        if (deadline.aborted) callbacks.onTimeout(stat, context, null);
        else if (!request.signal.aborted) callbacks.onError({ code, text: "O transporte nativo recusou o recurso HLS." }, context, null, stat);
      } catch {
        if (request.signal.aborted) return;
        if (deadline.aborted) callbacks.onTimeout(stat, context, null);
        else callbacks.onError({ code, text: "A conexão nativa com o recurso HLS foi interrompida." }, context, null, stat);
      } finally {
        this.close(id);
      }
    }

    close(id) {
      if (this.id !== id) return;
      this.id = null;
      this.request = null;
      bridge.postMessage({ brisaTransport: "hlsclose", id });
    }

    abort() {
      if (this.request) {
        this.stats.aborted = true;
        this.request.abort();
        bridge.postMessage({ brisaTransport: "hlsclose", id: this.id });
        this.request = null;
        this.id = null;
      } else {
        this.regular.abort();
      }
    }

    destroy() { this.abort(); this.regular.destroy(); }
  };
}
function eitherSignal(first, second) {
  const signals = [first, second];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  const aborted = signals.find(signal => signal.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  const forward = event => {
    for (const signal of signals) signal.removeEventListener("abort", forward);
    controller.abort(event.target.reason);
  };
  for (const signal of signals) signal.addEventListener("abort", forward, { once: true });
  return controller.signal;
}

async function probeMedia(raw, signal) {
  const url = makeSource(raw);
  if (!url) return null;
  try {
    const response = await fetch(url.href, { method: "HEAD", credentials: "omit", referrerPolicy: "no-referrer",
      signal: eitherSignal(signal, AbortSignal.timeout(3500)) });
    if (!response.ok) return [405, 501].includes(response.status) ? null : { code: response.status };
    return { type: response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "" };
  } catch { return null; }
}

function revealedFormat(type, entry) {
  if (/mpegurl/u.test(type ?? "")) return { hls: true };
  if (type === "application/dash+xml") return { dash: true };
  if (type === "video/mp2t" || type === "video/x-flv") return {
    transport: "direct", streamType: type === "video/mp2t" ? "mpegts" : "flv",
  };
  if (!type && !entry.audio && !/\.[a-z0-9]+$/iu.test(new URL(entry.url).pathname)) return { hls: true };
  return null;
}

function transportBridge() {
  return globalThis.chrome?.webview ?? globalThis.webkit?.messageHandlers?.brisaTransport;
}

const mediaLibraries = new Map();
function loadMediaLibrary(path, name) {
  if (!mediaLibraries.has(path)) {
    const pending = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = path;
      script.onload = () => resolve(globalThis[name]);
      script.onerror = () => {
        script.remove();
        mediaLibraries.delete(path);
        reject(Error("Biblioteca de reprodução indisponível."));
      };
      document.head.append(script);
    });
    mediaLibraries.set(path, pending);
  }
  return mediaLibraries.get(path);
}

async function startDash(state, autoplay) {
  try {
    const dashjs = await loadMediaLibrary("/dash.js", "dashjs");
    if (session !== state) return;
    const player = dashjs.MediaPlayer().create();
    const events = dashjs.MediaPlayer.events;
    state.dash = player;
    player.initialize(video, undefined, false);
    player.updateSettings({ streaming: { cmcd: { enabled: false } } });
    player.addRequestInterceptor(async request => {
      if (!makeSource(request.url, state.entry.url)) throw Error("Endereço DASH inválido.");
      return request;
    });
    player.on(events.ERROR, ({ error }) => {
      const response = error?.data?.response;
      const code = response?.status || response?.statusCode;
      fail(state, MEDIA_ACCESS_ERRORS.get(code) ?? "Não foi possível ler a transmissão MPEG-DASH. Confira o link, os codecs e o acesso à origem.", false);
    });
    player.on(events.STREAM_INITIALIZED, () => {
      if (session !== state) return;
      const levels = player.getRepresentationsByType("video");
      quality.replaceChildren(option("", "Automática"), ...levels.map(level =>
        option(level.id, qualityName(level.height, level.width))));
      qualityLabel.hidden = levels.length < 2;
    });
    player.attachSource(state.entry.url);
    if (state.entry.caption) addCaption(state, state.entry.caption);
    if (autoplay && !state.failed) {
      armStall(state, 25_000);
      player.setAutoPlay(true);
      video.addEventListener("canplay", () => beginPlayback(state), { once: true, signal: state.events.signal });
    }
  } catch {
    fail(state, "Não foi possível iniciar o leitor MPEG-DASH.", false);
  }
}

async function startTransport(state, autoplay) {
  try {
    const mpegts = await loadMediaLibrary("/mpegts.js", "mpegts");
    if (session !== state) return;
    if (!mpegts?.isSupported()) throw Error("Leitor MPEG-TS indisponível.");
    const native = state.entry.transport === "native";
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

    const player = mpegts.createPlayer({
      type: state.entry.streamType, isLive: state.entry.mode === "live", url: state.entry.url,
      cors: true, withCredentials: false,
    }, {
      ...(native ? { customLoader: TransportLoader, stashInitialSize: 256 * 1024 } : {}),
      enableWorker: false, autoCleanupSourceBuffer: state.entry.mode === "live",
    });
    state.transport = player;
    player.on(mpegts.Events.ERROR, (type, _detail, info) => {
      const code = Number(info?.code);
      const unavailable = code === 422 ? "A fonte HTTP precisa apontar para um endereço IPv4 público."
        : MEDIA_ACCESS_ERRORS.get(code);
      const unsupported = code === 415 || type === mpegts.ErrorTypes.MEDIA_ERROR;
      const message = unavailable ?? (unsupported ? "A fonte não entregou vídeo MPEG-TS ou FLV compatível."
        : code >= 300 ? `O servidor do sinal MPEG-TS ou FLV respondeu HTTP ${code}.`
          : "O sinal MPEG-TS ou FLV está indisponível. Confira o link e se a origem permite acesso pelo navegador.");
      fail(state, message, !unsupported && (code >= 500 && code !== 501 || !(code >= 300) && state.started));
    });
    player.attachMediaElement(video);
    player.load();
    if (state.entry.caption) addCaption(state, state.entry.caption);
    if (autoplay) beginPlayback(state);
  } catch {
    fail(state, "Não foi possível iniciar o leitor MPEG-TS ou FLV.", false);
  }
}

async function loadPlaylist(url, signal, addon = false) {
  signal = eitherSignal(signal, AbortSignal.timeout(30_000));
  const maxBytes = addon ? ADDON_BYTES : LIST_BYTES;
  const sizeError = addon ? "A resposta do complemento precisa ter até 4 MiB." : "A lista precisa ter até 16 MiB.";
  const response = await fetch(url.href, { credentials: "omit", signal,
    ...(addon ? { cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" } : {}) });
  const base = makeSource(response.url);
  if (!response.ok) throw new Error(`${addon ? "O complemento" : "A origem da lista"} respondeu HTTP ${response.status}.`);
  if (!response.body || !base) throw new Error(addon ? "O complemento não retornou dados." : "Não foi possível abrir essa lista.");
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
  const text = typeof value === "string" ? value.trim() : "";
  return /^(?:undefined|null|n\/?a)$/iu.test(text) ? "" : text.slice(0, limit);
}

function addonId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    && !/[\u0000-\u001f\u007f\p{Surrogate}]/u.test(value);
}

function addonType(value) {
  return addonId(value) && value.length <= 64 && value.trim() === value && ![".", ".."].includes(value);
}

function addonResource(manifest, resource, type, id, extra = "") {
  const url = new URL(`${resource}/${encodeURIComponent(type)}/${encodeURIComponent(id)}${extra ? "/" + extra : ""}.json`, manifest);
  url.search = manifest.search;
  return url;
}

function addonDiagnostic(event, details) {
  if (globalThis.brisaAddonDiagnostics === true) console.debug(`Brisa Play / complementos / ${event}`, details);
}

// Never persist playback or provider URLs in diagnostics. A manifest test does not
// change the most recent video result, and a failed stream never disables an add-on.
const videoResults = new WeakMap();
function recordVideoResult(list, detail) {
  if (!list || list.disabled) return;
  videoResults.set(list, {detail, at: Date.now()});
  addonDiagnostic("vídeo", {detail});
  addonHub.refreshVideo(list);
}

async function loadAddonJson(url, signal, resource = "manifest") {
  const deadline = eitherSignal(signal, AbortSignal.timeout(30_000));
  async function read() {
    const { text } = await loadPlaylist(url, deadline, true);
    try {
      const document = JSON.parse(text);
      if (document && typeof document === "object" && !Array.isArray(document)) return document;
    } catch {}
    throw new Error("O complemento retornou um JSON inválido.");
  }
  try {
    try { return await read(); }
    catch (error) {
      if (deadline.aborted || resource === "stream"
          || !(error instanceof TypeError || /respondeu HTTP (502|503|504)\.$/u.test(error?.message))) throw error;
      await new Promise(resolve => setTimeout(resolve, 300));
      deadline.throwIfAborted();
      return await read();
    }
  } catch (error) {
    const http = /respondeu HTTP (\d{3})\.$/u.exec(error?.message)?.[1];
    if (!signal.aborted || signal.reason?.name === "TimeoutError") {
      addonDiagnostic("falha no recurso", { resource, http: http ? Number(http) : undefined,
        timeout: error.name === "TimeoutError" });
    }
    throw error;
  }
}

function addonCatalogs(manifest) {
  return (Array.isArray(manifest?.catalogs) ? manifest.catalogs : []).slice(0, 512).flatMap(entry => {
    if (!addonType(entry?.type) || !addonId(entry.id) || [".", ".."].includes(entry.id)) return [];
    const required = Array.isArray(entry.extraRequired) ? entry.extraRequired : [];
    const filters = Array.isArray(entry.extra) ? entry.extra : [
      ...(Array.isArray(entry.extraSupported) ? entry.extraSupported : []), ...required,
    ].map(name => ({ name, isRequired: required.includes(name) }));
    const normalized = filters.map(filter => typeof filter === "string" ? { name: filter, isRequired: required.includes(filter) } : filter);
    if (normalized.some(filter => filter?.isRequired && !["search", "skip"].includes(filter.name))) return [];
    return [{ type: entry.type, id: entry.id, title: addonText(entry.name) || entry.id,
      searchable: normalized.some(filter => filter?.name === "search"),
      requiresSearch: normalized.some(filter => filter?.name === "search" && filter.isRequired),
      requiresSkip: normalized.some(filter => filter?.name === "skip" && filter.isRequired),
      paged: normalized.some(filter => filter?.name === "skip") || Number(entry.pageSize) > 0 }];
  });
}

function addonResourceSpecs(manifest, name) {
  return (Array.isArray(manifest?.resources) ? manifest.resources : []).slice(0, 32).flatMap(resource => {
    if (resource !== name && resource?.name !== name) return [];
    const declaration = typeof resource === "string" ? manifest : resource;
    const types = declaration.types ?? manifest.types;
    const prefixes = declaration.idPrefixes;
    return [{
      types: Array.isArray(types) ? types.filter(addonType) : null,
      prefixes: Array.isArray(prefixes) ? prefixes.filter(addonId).slice(0, 32) : null,
    }];
  });
}

function storedStreamSpecs(value) {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, 32).flatMap(spec => spec && typeof spec === "object" ? [{
    types: Array.isArray(spec.types) ? spec.types.filter(addonType) : null,
    prefixes: Array.isArray(spec.prefixes) ? spec.prefixes.filter(addonId).slice(0, 32) : null,
  }] : []);
}

function isBestCine(url) {
  return url?.origin === BESTCINE_ORIGIN;
}

function addonSetupUrl(list) {
  const manifest = makeSource(list?.url);
  if (!manifest || !isAddonManifest(manifest)) return null;
  return new URL(isBestCine(manifest) ? "/" : "configure", manifest);
}

function showConfiguredLinkForm() {
  get("source-picker").open = true;
  address.value = "";
  address.focus();
  feedback("Cole o link do complemento já configurado. Ele fica guardado neste perfil do Brisa Play.");
}

function renderAddonSetup(list) {
  const setup = list?.configurationRequired ? addonSetupUrl(list) : null;
  const panel = get("addon-setup");
  const link = get("open-addon-setup");
  panel.hidden = !setup;
  if (!setup) { link.removeAttribute("href"); return; }
  get("addon-setup-name").textContent = `${list.title} · Configuração pendente`;
  link.href = setup.href;
}

get("enter-addon-link").addEventListener("click", showConfiguredLinkForm);

function supportsAddonResource(specs, type, id) {
  return Boolean(addonResourceType(specs, type, id));
}

function isSeriesType(type) {
  return typeof type === "string" && /^(?:series?|tvseries|tv_series|tv-show|tvshow|show|anime)$/iu.test(type);
}

function addonResourceType(specs, type, id) {
  if (!specs) return type;
  for (const spec of specs) {
    if (spec.prefixes?.length && !spec.prefixes.some(prefix => id.startsWith(prefix))) continue;
    if (!spec.types || spec.types.includes(type)) return type;
    if (isSeriesType(type)) {
      const alias = spec.types.find(isSeriesType);
      if (alias) return alias;
    }
  }
  return null;
}

function portugueseField(value) {
  return typeof value === "object" && value !== null
    ? addonText(value[PLAYER_LOCALE] ?? value["pt-br"] ?? value.pt, 2200)
    : "";
}

function addonTitle(record) {
  return (portugueseField(record?.name) || portugueseField(record?.title)
    || addonText(record?.namePtBr ?? record?.titlePtBr ?? record?.name ?? record?.title)).slice(0, 160);
}

function detailPeople(value, limit) {
  const people = Array.isArray(value) ? value.slice(0, limit) : [value];
  return people.map(person => addonText(person?.name ?? person, 120)).filter(Boolean).join(", ");
}

function detailTrailer(meta) {
  for (const list of [meta?.trailerStreams, meta?.trailers, meta?.trailer]) {
    for (const trailer of Array.isArray(list) ? list.slice(0, 20) : [list]) {
      const id = typeof trailer === "string" ? trailer : trailer?.ytId ?? trailer?.youtubeId ?? trailer?.source;
      if (typeof id === "string" && /^[A-Za-z0-9_-]{11}$/u.test(id)) return id;
    }
  }
  return "";
}

function addonCanonicalIdentity(meta, type, id) {
  const ids = meta?.externalIds && typeof meta.externalIds === "object" ? meta.externalIds
    : meta?.ids && typeof meta.ids === "object" ? meta.ids : {};
  const imdb = [meta?.imdb_id, meta?.imdbId, meta?.imdb, ids.imdb, ids.imdb_id]
    .find(value => typeof value === "string" && /^tt\d{5,12}$/u.test(value));
  if (imdb) return "imdb:" + imdb;
  const canonicalType = isSeriesType(type) ? "series" : "movie";
  const tmdb = [meta?.tmdb_id, meta?.tmdbId, ids.tmdb, ids.tmdb_id]
    .find(value => typeof value === "string" && /^\d{1,12}$/u.test(value)
      || Number.isSafeInteger(value) && value > 0);
  if (tmdb != null) return "tmdb:" + canonicalType + ":" + String(tmdb);
  const tvdb = [meta?.tvdb_id, meta?.tvdbId, ids.tvdb, ids.tvdb_id]
    .find(value => typeof value === "string" && /^\d{1,12}$/u.test(value)
      || Number.isSafeInteger(value) && value > 0);
  if (tvdb != null) return "tvdb:" + canonicalType + ":" + String(tvdb);
  if (/^tt\d{5,12}$/u.test(id)) return "imdb:" + id;
  return type + ":" + id;
}

function addonDetails(meta, base) {
  const rating = Number(String(meta?.imdbRating ?? "").replace(",", "."));
  const descriptionPt = portugueseField(meta?.description) || addonText(meta?.descriptionPtBr, 2200)
    || (/^pt(?:[-_]|$)/iu.test(meta?.language ?? "") ? addonText(meta?.description, 2200) : "");
  return {
    art: [meta?.poster, meta?.background, meta?.backdrop, meta?.logo].map(raw => makeSource(raw, base)?.href).find(Boolean),
    scene: [meta?.scene, meta?.still, meta?.thumbnail].map(raw => makeSource(raw, base)?.href).find(Boolean),
    background: makeSource(meta?.background, base)?.href || makeSource(meta?.backdrop, base)?.href,
    runtime: Number.isInteger(meta?.runtime) && meta.runtime > 0 ? `${meta.runtime} min` : addonText(meta?.runtime, 40),
    director: detailPeople(meta?.director ?? meta?.directors, 3),
    cast: detailPeople(meta?.cast ?? meta?.actors, 6),
    trailerId: detailTrailer(meta),
    description: descriptionPt || addonText(meta?.description, 2200),
    descriptionPt,
    year: addonText(String(meta?.releaseInfo ?? meta?.year ?? ""), 30),
    rating: rating > 0 && rating <= 10 ? rating : null,
    genres: (Array.isArray(meta?.genres) ? meta.genres.slice(0, 5)
      : Array.isArray(meta?.genre) ? meta.genre.slice(0, 5) : [meta?.genre])
      .map(value => addonText(value, 40)).filter(Boolean),
  };
}

async function loadAddonCatalog(manifestUrl, signal, saved, index, offset, query, page) {
  let title = saved?.title;
  let catalogs = saved?.addon?.catalogs;
  let catalogUrl = saved?.addon?.catalogUrl ?? manifestUrl;
  let streams = saved?.addon?.streams;
  let metadata = saved?.addon?.metadata;
  let info = saved?.info;
  let providerId = saved?.providerId;
  if (!catalogs || index === undefined) {
    const manifest = await loadAddonJson(manifestUrl, signal);
    info=addonInfo(manifest);
    title = addonText(manifest?.name, 100);
    providerId = addonId(manifest?.id) ? manifest.id : undefined;
    streams = addonResourceSpecs(manifest, "stream");
    metadata = addonResourceSpecs(manifest, "meta");
    catalogs = addonCatalogs(manifest);
    addonDiagnostic("manifesto lido", { declaredCatalogs: Array.isArray(manifest?.catalogs) ? manifest.catalogs.length : 0,
      acceptedCatalogs: catalogs.length, streamResources: streams.length, metaResources: metadata.length });
    if (title && manifest?.behaviorHints?.configurationRequired === true && !catalogs.length
        && (!streams.length || !manifestUrl.search && manifestUrl.pathname === "/manifest.json")) {
      return { entries: [], list: { key: `all ${manifestUrl.href}`, title, info, mode: "all", url: manifestUrl.href,
        providerId, configurationRequired: true, streamSpecs: [],
        addon: { catalogs: [], index: -1, catalogUrl: manifestUrl, streams: [], metadata } } };
    }
    if (!title || (!catalogs.length && !streams.length)) {
      throw new Error("O manifesto não oferece catálogos ou fontes compatíveis.");
    }
    const previouslySelected = saved?.addon?.catalogs[saved.addon.index] ?? saved?.catalog;
    index = catalogs.findIndex(entry => entry.type === previouslySelected?.type && entry.id === previouslySelected.id);
    if (index < 0) index = Math.max(0, catalogs.findIndex(entry => entry.searchable));
    if (page && (!catalogs[index] || catalogPriority(catalogs[index], page) !== 0)) {
      const preferred = catalogs.findIndex(entry => catalogPriority(entry, page) === 0);
      index = preferred >= 0 ? preferred : catalogs.findIndex(entry => catalogPriority(entry, page) > 0);
    }
  }
  // Discover the list before loading its first page. A failed category must not hide its siblings.
  if (page && !saved?.addon && catalogs.length) {
    return {entries:[],list:{key:saved?.key ?? "all " + manifestUrl.href, title, info, mode:"all", url:manifestUrl.href,
      providerId, streamSpecs:streams, addon:{catalogs,index:Math.max(index,0),catalogUrl,streams,metadata,query:"",awaitingCategory:true}}};
  }
  const category = catalogs[index];
  function sourcesOnly() {
    return { entries: [], list: { key: `all ${manifestUrl.href}`, title, info, mode: "all", url: manifestUrl.href,
      providerId, streamSpecs: streams, addon: { catalogs: [], index: -1, catalogUrl, streams, metadata, providerOnly: true } } };
  }
  if (!category && catalogs.length && page) {
    const result = sourcesOnly();
    Object.assign(result.list.addon, { catalogs, index: 0, providerOnly: false, query: "", awaitingCategory: true });
    return result;
  }
  if (!category) return sourcesOnly();
  const extra = [];
  if (query && category.searchable) extra.push("search=" + encodeURIComponent(query));
  if (category.paged && (offset || category.requiresSkip)) extra.push("skip=" + offset);
  const url = addonResource(catalogUrl, "catalog", category.type, category.id, extra.join("&"));
  let result = null;
  if (!category.requiresSearch || query) {
    result = await loadAddonJson(url, signal, "catalog");
  }
  const titles = Array.isArray(result?.metas) ? result.metas : [];
  const seen = new Set();
  const entries = [];
  for (const item of titles) {
    const name = addonTitle(item);
    const rawType = item?.type ?? category.type;
    const type = isSeriesType(rawType) || isSeriesType(category.type) ? "series" : rawType;
    if (!name || !addonType(type) || !addonId(item.id)) continue;
    const key = JSON.stringify([manifestUrl.href, type, item.id]);
    if (seen.has(key)) continue;
    seen.add(key);
    const isLive = ["tv", "channel"].includes(type)
      || (!["movie", "series"].includes(type) && (item.behaviorHints?.isLive ?? (type === "sport")) === true);
    const mode = isLive ? "live" : "vod";
    const defaultVideoId = addonId(item.behaviorHints?.defaultVideoId) ? item.behaviorHints.defaultVideoId : undefined;
    entries.push({ key, title: name, mode, note: category.title, ...addonDetails(item, catalogUrl),
      catalogThemes: new Map(category.title ? [[searchKey(category.title), category.title]] : []),
      catalogIds: new Set([JSON.stringify([category.type, category.id])]),
      channelId: mode === "live" ? item.tvgId ?? item.channelId ?? item.id : undefined,
      addon: { manifestUrl, catalogUrl, type, id: item.id, declaration: category.id, streams, metadata, defaultVideoId,
        videos: Array.isArray(item.videos) ? item.videos.slice(0, 2000) : [] } });
    if (entries.length >= SOURCE_LIMIT) break;
  }
  addonDiagnostic("catálogo lido", { offset, search: Boolean(query && category.searchable),
    receivedItems: titles.length, acceptedItems: entries.length });
  return { entries, list: { key: `all ${manifestUrl.href}`, title, info, mode: "all", url: manifestUrl.href,
    catalog: { type: category.type, id: category.id }, providerId, streamSpecs: streams,
    addon: { catalogs, index, query, catalogUrl, streams, metadata,
      // Skip counts raw results, including duplicates and invalid records.
      pageSignature: category.paged ? JSON.stringify(entries.map(entry => entry.addon.id)) : null,
      next: category.paged && titles.length && offset + titles.length < SOURCE_LIMIT ? offset + titles.length : null } } };
}

function addonRequestHeaders(stream) {
  const request = stream?.behaviorHints?.proxyHeaders?.request;
  if (!request || typeof request !== "object" || Array.isArray(request)) return null;
  const headers = {};
  const forbidden = /^(?:accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|expect|host|keep-alive|te|trailer|transfer-encoding|upgrade)$/iu;
  for (const [name, value] of Object.entries(request).slice(0, 32)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/u.test(name) || forbidden.test(name)
        || /^(?:proxy-|sec-)/iu.test(name) || typeof value !== "string" || value.length > 4096
        || /[\r\n\u0000]/u.test(value)) continue;
    headers[name] = value;
  }
  return Object.keys(headers).length ? headers : null;
}

function addonSources(streams, entry) {
  if (!Array.isArray(streams)) return [];
  const seen = new Set();
  return streams.slice(0, 100).flatMap(stream => {
    const base = stream?.manifestUrl;
    const direct = makeSource(stream?.url, base, true);
    const external = makeSource(stream?.externalUrl, base);
    const url = direct ?? external;
    if (!url) return [];
    const proxyHeaders = addonRequestHeaders(stream);
    const notWebReady = stream?.behaviorHints?.notWebReady === true;
    if (stream?.behaviorHints?.proxyHeaders?.request && !proxyHeaders) {
      addonDiagnostic("cabeçalhos de autenticação inválidos", { resource: "stream" });
      return [];
    }
    const key = (direct ? "media " : "page ") + url.href;
    if (seen.has(key)) return [];
    seen.add(key);
    const label = addonText(stream.description, 100) || addonText(stream.title, 100) || addonText(stream.name, 100) || url.hostname;
    const providerList = base instanceof URL ? playlists.get("all " + base.href) : null;
    const sourceMeta = {
      mime: addonText(stream.mimeType || stream.contentType, 100).split(";")[0].trim().toLowerCase(),
      videoCodec: addonText(stream.videoCodec || stream.codec, 80),
      audioCodec: addonText(stream.audioCodec, 80),
      filename: addonText(stream.behaviorHints?.filename, 180),
      declaredHeight: Number(stream.height || stream.videoHeight || stream.behaviorHints?.videoSize?.height) || 0,
      audioOnlyHint: stream.audioOnly === true || /^audio\//iu.test(addonText(stream.mimeType || stream.contentType, 100)),
    };
    if (!direct) return [{ name: label, external: url.href, providerList, sourceMeta }];
    const mime = addonText(stream.mimeType || stream.contentType, 100).split(";")[0].trim().toLowerCase();
    const hls = hlsPath.test(url.pathname) || /^(?:application|audio)\/(?:vnd\.apple\.|x-)?mpegurl$/u.test(mime);
    const dash = !hls && mime === "application/dash+xml";
    const relaySupported = !dash && !transportPath.test(url.pathname);
    const media = { ...remoteEntry(url, entry.mode, entry.title, hls,
      Boolean((proxyHeaders || notWebReady) && relaySupported && !globalThis.chrome?.webview)),
      note: entry.note, art: entry.art, mediaInfo: entry,
      ...(proxyHeaders && { proxyHeaders }), ...(notWebReady && { notWebReady }),
      providerList, sourceMeta };
    if (dash) media.dash = true;
    if (globalThis.chrome?.webview && entry.mode === "vod" && media.upgraded && !media.hls && !media.dash
        && !media.transport && !media.audio && (!url.port || url.port === "8880") && base instanceof URL && base.protocol === "https:") {
      media.httpVideo = {url:url.href, provider:base.origin};
    }
    if (entry.episodeContext) media.markers = episodeMarkers(stream);
    if (media.officialPage) return [{ name: "Abrir na Pluto TV", external: media.officialPage, official: true }];
    const identityText = [stream.title, stream.name, stream.behaviorHints?.filename].filter(value => typeof value === "string" && value.trim());
    const hint = [stream.name, stream.title, stream.description, stream.behaviorHints?.filename,
      stream.videoCodec, stream.audioCodec, stream.codec, mime, url.pathname].map(value => addonText(value, 200)).join(" ");
    const http = media.httpVideo || media.transport === "native" || media.nativeHls;
    return [{ name: http ? `${label} · HTTP` : label, media, hint, identityText, rank: addonStreamRank(media, hint),
      providerList, sourceMeta }];
  });
}

// Metadata contradiction screening only; decoded pixels still need human/visual confirmation.
function addonIdentityTokens(value) {
  const ignored = new Set(["the","and","for","with","from","1080p","720p","576p","480p","2160p",
    "web","webdl","webrip","bluray","bdrip","h264","h265","hevc","x264","x265","aac","dublado","legendado","dual"]);
  return searchKey(addonText(value, 240)).split(/\s+/u)
    .filter(token => token.length >= 3 && !ignored.has(token) && !/^s?\d{1,3}e?\d{0,3}$/u.test(token));
}

function addonChoiceIdentity(choice, entry) {
  if (!entry?.episodeContext) return "unknown";
  const expected = addonIdentityTokens(entry.title.split(" · ")[0]);
  if (expected.length < 2) return "unknown";
  const labels = (Array.isArray(choice.identityText) ? choice.identityText : [choice.identityText])
    .map(addonIdentityTokens).filter(tokens => tokens.length >= 2);
  if (!labels.length) return "unknown";
  const overlaps = labels.map(tokens => expected.filter(token => tokens.includes(token)).length);
  if (overlaps.some(overlap => overlap / expected.length >= 0.5)) return "match";
  return overlaps.every(overlap => overlap === 0) ? "mismatch" : "unknown";
}

function addonProbeDiagnostic(error, fallback = "Não foi possível confirmar") {
  const code = Number(error?.response?.code || error?.response?.status || error?.code || 0);
  const details = addonText(error?.details || error?.reason || error?.message, 180);
  const status = code === 401 || code === 403 || code === 404 || code === 410 || code === 429
    ? "blocked" : /manifest|playlist/iu.test(details) ? "playlist-error"
      : /codec|demux|buffer|decode/iu.test(details) ? "decode-error" : "network-error";
  return { status, httpStatus: code || 0, detail: details || fallback };
}

async function prepareAddonMedia(choice, signal) {
  const original = choice.media;
  if (!original || globalThis.chrome?.webview || !(original.proxyHeaders || original.notWebReady)) return original;
  if (original.dash || original.transport) throw new Error("O relay autenticado ainda não oferece suporte a este transporte DASH/MPEG-TS.");
  if (choice.relayMedia && choice.relayExpires > Date.now()) return choice.relayMedia;
  const response = await fetch("/api/media-session", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: original.url, headers: original.proxyHeaders || {}, hls: original.hls === true }),
    signal,
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const result = await response.json();
  if (typeof result.ticket !== "string" || !/^[a-f0-9]{48}$/u.test(result.ticket)) throw new Error("Resposta inválida.");
  const relay = new URL("/media-relay", location.origin);
  relay.searchParams.set("url", original.url);
  relay.searchParams.set("ticket", result.ticket);
  choice.relayTicket = result.ticket;
  choice.relayExpires = Date.now() + Math.max(60, Number(result.expiresIn) || 14400) * 1000 - 30_000;
  choice.relayMedia = { ...original, originalUrl: original.url, url: relay.href,
    proxyHeaders: undefined, notWebReady: false };
  return choice.relayMedia;
}

async function verifyAddonChoice(choice, signal) {
  if (!choice.media || choice.media.httpVideo || signal.aborted) return { status: "unknown" };
  let media;
  try { media = await prepareAddonMedia(choice, signal); }
  catch (error) {
    return { status: "unavailable", diagnostic: { status: "relay-error",
      message: "Não foi possível preparar a conexão autenticada: " + addonText(error.message, 120) } };
  }
  if (signal.aborted) return { status: "unknown" };
  const probe = document.createElement("video");
  probe.preload = "auto";
  probe.muted = true;
  probe.playsInline = true;
  let engine = null;
  let timer;
  let settled = false;
  return new Promise(resolve => {
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      try { engine?.destroy?.(); } catch {}
      try { engine?.reset?.(); } catch {}
      probe.pause();
      probe.removeAttribute("src");
      probe.load();
      resolve(result);
    };
    const aborted = () => finish({ status: "unknown" });
    const inspect = () => {
      if (probe.videoWidth > 0 && probe.videoHeight > 0) {
        finish({ status: "verified", width: probe.videoWidth, height: probe.videoHeight, duration: Number.isFinite(probe.duration) ? probe.duration : 0 });
      } else if (choice.sourceMeta?.audioOnlyHint && probe.readyState >= 2 && probe.videoWidth === 0) {
        finish({ status: "audio-only" });
      }
    };
    probe.addEventListener("loadeddata", inspect);
    probe.addEventListener("loadedmetadata", () => setTimeout(inspect, 300), { once: true });
    probe.addEventListener("error", () => {
      const code = probe.error?.code;
      finish({ status: code === 3 || code === 4 ? "unsupported" : "unavailable",
        diagnostic: { status: "native-media-error", code: code || 0,
          message: probe.error?.message || "O navegador não forneceu detalhes adicionais." } });
    }, { once: true });
    timer = setTimeout(() => finish({ status: "unknown", diagnostic: { status: "timeout", message: "O teste excedeu 6,5 segundos; a fonte não foi descartada." } }), 6500);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) return aborted();

    const load = async () => {
      try {
        if (media.hls && globalThis.Hls?.isSupported()) {
          const Hls = globalThis.Hls;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 0,
            // Probe through the same authenticated native transport as real playback.
            ...(globalThis.chrome?.webview
              ? { loader: nativeHlsLoader(media.url, media.proxyHeaders) }
              : {}),
          });
          engine = hls;
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) finish({ status: data.type === Hls.ErrorTypes.MEDIA_ERROR ? "unsupported" : "unavailable",
              diagnostic: addonProbeDiagnostic(data, "Falha fatal ao carregar a playlist ou os segmentos HLS.") });
          });
          hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
            const levels = data.levels || hls.levels || [];
            const best = levels.filter(level => Number(level.height) > 0)
              .sort((a, b) => b.height - a.height)[0];
            if (best) {
              choice.detectedHeight = best.height;
              choice.rank = addonStreamRank(media, choice.hint, { height: best.height });
            }
          });
          hls.on(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(media.url));
          hls.attachMedia(probe);
          return;
        }
        if (media.dash) {
          const dashjs = await loadMediaLibrary("/dash.js", "dashjs");
          if (settled || !dashjs?.MediaPlayer) return;
          const player = dashjs.MediaPlayer().create();
          engine = { reset: () => player.reset() };
          player.on(dashjs.MediaPlayer.events.ERROR, event => finish({ status: "unavailable",
            diagnostic: addonProbeDiagnostic(event?.error || event, "Falha ao carregar o manifesto ou os segmentos DASH.") }));
          player.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
            const levels = player.getRepresentationsByType("video") || [];
            const best = levels.filter(level => Number(level.height) > 0)
              .sort((a, b) => b.height - a.height)[0];
            if (best) {
              choice.detectedHeight = best.height;
              choice.rank = addonStreamRank(media, choice.hint, { height: best.height });
            }
          });
          player.initialize(probe, media.url, false);
          player.setAutoPlay(false);
          return;
        }
        if (media.transport) {
          const mpegts = await loadMediaLibrary("/mpegts.js", "mpegts");
          if (settled || !mpegts?.isSupported?.()) return;
          const player = mpegts.createPlayer({
            type: media.streamType || "mpegts",
            url: media.url,
            isLive: media.mode === "live",
          }, { enableWorker: false });
          engine = player;
          player.on(mpegts.Events.ERROR, (_type, detail, info) => finish({ status: "unavailable",
            diagnostic: { status: "transport-error", message: addonText(detail || info, 180) || "Falha no transporte MPEG-TS." } }));
          player.attachMediaElement(probe);
          player.load();
          return;
        }
        if (media.hls && !probe.canPlayType("application/vnd.apple.mpegurl")) {
          finish({ status: "unknown" });
          return;
        }
        probe.src = media.url;
        probe.load();
      } catch {
        finish({ status: "unknown" });
      }
    };
    void load();
  });
}

// The native HLS bridge keeps one active playlist origin per WebView. Serialize
// desktop HLS probes so concurrent candidates cannot overwrite each other's origin.
let nativeHlsProbeQueue = Promise.resolve();

async function verifyAddonChoices(choices, signal) {
  const candidates = choices.filter(choice => choice.media && !choice.media.httpVideo && choice.rank !== null)
    .sort((a, b) => b.rank - a.rank).slice(0, 8);
  for (const choice of choices) if (choice.media) choice.probeStatus = "unknown";
  let cursor = 0;
  const workers = Array.from({ length: Math.min(8, candidates.length) }, async () => {
    while (cursor < candidates.length && !signal.aborted) {
      const choice = candidates[cursor++];
      let result;
      if (globalThis.chrome?.webview && choice.media?.hls) {
        const previous = nativeHlsProbeQueue;
        let release;
        nativeHlsProbeQueue = new Promise(resolve => { release = resolve; });
        await previous;
        try {
          result = await verifyAddonChoice(choice, signal);
        } finally {
          release();
        }
      } else {
        result = await verifyAddonChoice(choice, signal);
      }
      choice.probeStatus = result.status;
      choice.audioOnly = result.status === "audio-only";
      choice.probeResult = result;
      choice.detectedHeight = result.height || 0;
      if (result.status === "verified") {
        choice.rank = addonStreamRank(choice.media, choice.hint, { height: result.height });
      }
    }
  });
  await Promise.all(workers);
  const counts = { verified: 0, audioOnly: 0, unsupported: 0, unavailable: 0, unknown: 0 };
  for (const choice of candidates) {
    const key = choice.probeStatus === "audio-only" ? "audioOnly" : choice.probeStatus;
    counts[key] = (counts[key] || 0) + 1;
  }
  addonDiagnostic("verificação de fontes concluída", {
    tested: candidates.length, ...counts,
    bestVerifiedHeight: Math.max(0, ...candidates.filter(choice => choice.probeStatus === "verified")
      .map(choice => choice.detectedHeight)),
  });
  return choices;
}

function addonStreamRank(media, hint, detected) {
  const path = new URL(media.url).pathname;
  const format = (typeof detected === "string" ? detected : detected?.format)
    || /\.(mp4|m4v|mov|webm|mkv|ogv)\/?$/iu.exec(path)?.[1]?.toLowerCase()
    || /\b(mp4|m4v|webm|mkv)\b/iu.exec(hint)?.[1]?.toLowerCase();
  const mp4 = format === "mp4" || format === "m4v";
  const mediaType = mp4 || format === "mov" ? "video/mp4" : format === "webm" ? "video/webm"
    : format === "ogv" ? "video/ogg" : format === "mkv" ? "video/x-matroska" : "";
  const nativeHls = video.canPlayType("application/vnd.apple.mpegurl");
  if (media.hls && !globalThis.Hls?.isSupported() && (!nativeHls || media.nativeHls)) return null;
  if ((media.dash || media.transport) && !globalThis.MediaSource && !globalThis.ManagedMediaSource) return null;
  const direct = !media.hls && !media.dash && !media.transport;
  const unsupportedContainer = direct && mediaType && !video.canPlayType(mediaType);
  // Container support hints are not definitive; retain the source as a low-priority fallback.
  const codec = /\b(?:hevc|hev1|hvc1|[xh][. ]?265)\b/iu.test(hint) ? "hvc1.1.6.L93.B0"
    : /\bav0?1\b/iu.test(hint) ? "av01.0.08M.08"
      : /\bvp0?9\b/iu.test(hint) ? "vp09.00.10.08"
        : /\b(?:avc1?|[xh][. ]?264)\b/iu.test(hint) ? "avc1.640028" : "";
  const audio = /\b(?:e-?ac-?3|ddp)\b/iu.test(hint) ? "ec-3" : /\bac-?3\b/iu.test(hint) ? "ac-3"
    : /\bdts\b/iu.test(hint) ? "dtsc" : /\btruehd\b/iu.test(hint) ? "mlpa" : "";
  // Release labels are hints. Keep an unconfirmed codec as a last resort for native playback.
  const unsupportedCodec = [codec, audio].some(value => value && !video.canPlayType(
    `${direct && mediaType || "video/mp4"}; codecs="${value}"`));
  const height = Number(detected && typeof detected === "object" ? detected.height : 0)
    || Number(/\b(2160|1440|1080|720|576|480|360)p\b/iu.exec(hint)?.[1]) || (/\b4k\b/iu.test(hint) ? 2160 : 0);
  const tier = direct && (mp4 || media.httpVideo && !format) ? 4 : media.hls ? 3 : media.dash || mediaType ? 2 : 1;
  const needsUpgrade = media.upgraded && !media.httpVideo;
  return tier * 10_000 + height - (needsUpgrade ? 5000 : media.httpVideo || media.nativeHls ? 2500 : 0)
    - (unsupportedContainer || unsupportedCodec ? 50_000 : 0);
}

const addonEpisodes = get("addon-episodes");
const addonChoices = get("addon-stream-choices");
const sourceOptions = get("source-options");
const episodeMenu = get("episode-menu");
const addonStatus = get("addon-stream-status");
const addonPanel = get("addon-stream-panel");
const addonDetailsPanel = get("addon-details");
const knownGenres = new Map(Object.entries({
  action: "Ação", adventure: "Aventura", animation: "Animação", biography: "Biografia", comedy: "Comédia",
  crime: "Crime", documentary: "Documentário", drama: "Drama", family: "Família", fantasy: "Fantasia",
  history: "História", horror: "Terror", kids: "Infantil", music: "Música", musical: "Musical",
  mystery: "Mistério", romance: "Romance", "sci-fi": "Ficção científica", "science fiction": "Ficção científica",
  sport: "Esporte", sports: "Esportes", thriller: "Suspense", war: "Guerra", western: "Faroeste",
  "reality-tv": "Reality show", "film-noir": "Cinema noir", "short": "Curta-metragem",
}));
function genreName(value) {
  const label = addonText(value, 40);
  return knownGenres.get(searchKey(label)) ?? label;
}

const translationRequests = new Map();
const translatedText = new Map();
let translationId = crypto.getRandomValues(new Uint32Array(1))[0];

globalThis.brisaMetadataTranslated = (id, value) => {
  const pending = translationRequests.get(id);
  if (!pending) return;
  translationRequests.delete(id);
  clearTimeout(pending.timer);
  const result = addonText(value, 3400);
  pending.resolve(result || null);
};

function translateMetadata(text) {
  if (translatedText.has(text)) return translatedText.get(text);
  const host = globalThis.chrome?.webview ?? globalThis.webkit?.messageHandlers?.brisaMetadataTranslate;
  const task = host ? new Promise(resolve => {
    const id = translationId = (translationId + 1) >>> 0;
    const timer = setTimeout(() => globalThis.brisaMetadataTranslated(id, null), TRANSLATION_TIMEOUT);
    translationRequests.set(id, { resolve, timer });
    try { host.postMessage({ brisaMetadataTranslate: true, id, text }); }
    catch { globalThis.brisaMetadataTranslated(id, null); }
  }) : translateInBrowser(text);
  if (translatedText.size >= 160) translatedText.delete(translatedText.keys().next().value);
  translatedText.set(text, task);
  void task.then(value => { if (!value) translatedText.delete(text); });
  return task;
}

async function translateInBrowser(text) {
  try {
    if (!globalThis.Translator || !globalThis.LanguageDetector || await LanguageDetector.availability() !== "available") return null;
    const detector = await LanguageDetector.create();
    const [language] = await detector.detect(text);
    detector.destroy();
    if (!language?.detectedLanguage) return null;
    const sourceLanguage = language.detectedLanguage;
    if (/^pt(?:-|$)/iu.test(sourceLanguage)) return text;
    const options = { sourceLanguage, targetLanguage: "pt" };
    if (await Translator.availability(options) !== "available") return null;
    const translator = await Translator.create(options);
    try { return await translator.translate(text); }
    finally { translator.destroy(); }
  } catch { return null; }
}

function clearAddonSelection() {
  addonPlaybackSerial++;
  httpVideoOptions.hidden = true;
  loading(addonPlayback);
  loading(addonStreamRequest);
  addonPlayback?.abort();
  addonPlayback = null;
  addonStreamRequest?.abort();
  addonStreamRequest = null;
  selectedAddonEntry = null;
  refreshEpisodeButtons();
  artworkStage.hidden = true;
  closePreview.hidden = true;
  addonPanel.hidden = true;
  addonDetailsPanel.hidden = true;
}

async function playAddonSource(choice, queue = null, position) {
  const serial = ++addonPlaybackSerial;
  let media = choice.media;
  if (media && (media.proxyHeaders || media.notWebReady) && !globalThis.chrome?.webview) {
    addonStatus.textContent = "Preparando acesso à fonte…";
    try { media = await prepareAddonMedia(choice, addonStreamRequest?.signal); }
    catch (error) {
      if (serial !== addonPlaybackSerial || error.name === "AbortError") return;
      const message = error.message?.includes("DASH/MPEG-TS")
        ? "Esta fonte exige cabeçalhos, mas usa um transporte que ainda não pode ser encaminhado com segurança."
        : "Não foi possível preparar a conexão autenticada com esta fonte.";
      if (queue) {
        choice.rejected = true;
        const next = queue.choices[queue.index + 1];
        if (next) { queue.index++; void playAddonSource(next, queue, position); return; }
      }
      addonStatus.textContent = message;
      status(message, true);
      return;
    }
  }
  if (serial !== addonPlaybackSerial) return;
  start(media, position, 0, true, false, "", queue);
  if (session?.entry.mediaInfo !== media.mediaInfo || (queue && queue.choices[queue.index] !== choice)) return;
  for (const button of addonChoices.querySelectorAll("button[aria-pressed]")) {
    button.setAttribute("aria-pressed", String(button === choice.button));
  }
  if (queue) {
    addonStatus.textContent = `Testando fonte ${queue.index + 1} de ${queue.choices.length}…`;
  } else {
    addonStatus.textContent = "";
    screen.scrollIntoView({ block: "nearest" });
    mediaPlay.focus({ preventScroll: true });
  }
}

function renderTitleArtwork(entry) {
  const backdrop = entry.mode === "vod" && entry.background;
  const showPoster = () => {
    stageImage.dataset.format = "poster";
    setArtwork(stageImage, entry.art);
  };
  if (!backdrop) return showPoster();
  stageImage.dataset.format = "wide";
  setArtwork(stageImage, backdrop, showPoster);
}

function showAddonSources(entry) {
  if (session) stop();
  else clearAddonSelection();
  const request = new AbortController();
  addonPlayback = request;
  selectedAddonEntry = entry;
  renderResume();
  autoplayNextLabel.hidden = true;
  addonEpisodes.replaceChildren();
  addonChoices.replaceChildren();
  playingTitle.textContent = entry.title;
  get("playing-credit").hidden = true;
  get("open-official-media").hidden = true;
  video.hidden = true;
  audioCover.hidden = true;
  mediaActions.hidden = true;
  screen.hidden = false;
  closePreview.hidden = false;
  artworkStage.hidden = false;
  renderTitleArtwork(entry);
  addonPanel.hidden = false;
  status("");
  showAddonDetails(entry);
  screen.scrollIntoView({ block: "start" });
  playingTitle.focus({ preventScroll: true });
  return request;
}

closePreview.addEventListener("click", () => {
  const card = [...items.querySelectorAll(".catalog-entry")].find(node => node.dataset.entry === selectedAddonEntry?.key);
  stop();
  (card?.isConnected ? card : search).focus();
});

function relatedAddonTitles(entry) {
  if (entry.mode !== "vod" || !entry.addon) return [];
  const { genreKeys, year } = discoveryMetadata(entry);
  const catalog = [...sources.values()].filter(candidate => candidate.mode === "vod" && installedAddonEntry(candidate));
  const affinity = viewingAffinity(catalog);
  const ranked = [];
  const selected = favoriteId(entry);
  for (const candidate of catalog) {
    const id = favoriteId(candidate);
    if (id === selected) continue;
    const data = discoveryMetadata(candidate);
    const common = genreKeys.filter(key => data.genreKeys.includes(key)).length;
    const proximity = year && data.year ? 1 / (1 + Math.abs(data.year - year)) : 0;
    const rating = Number.isFinite(candidate.rating) ? candidate.rating : 0;
    const sameType = candidate.addon.type === entry.addon.type;
    ranked.push({ candidate, id, score: common * 3 + proximity + rating / 10 + (sameType ? 2 : 0)
      + Math.min(4, affinity.score(candidate)) - (affinity.seen.has(id) ? 5 : 0) });
  }
  ranked.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const related = [];
  for (const { candidate, id } of ranked) {
    if (seen.has(id)) continue;
    seen.add(id);
    related.push(candidate);
    if (related.length === 6) break;
  }
  return related;
}

function moveRelatedFocus(event, target) {
  if (!target || !target.getClientRects().length || target.disabled) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderRelatedTitles(row, related, choose, previous) {
  row.classList.add("related-titles");
  row.replaceChildren();
  for (const candidate of related) {
    const button = makeButton("");
    const art = document.createElement("span");
    art.className = "related-art";
    art.setAttribute("aria-hidden", "true");
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "eager";
    image.hidden = true;
    art.append(image);
    const copy = document.createElement("span");
    copy.className = "related-copy";
    const name = document.createElement("strong");
    name.className = "related-name";
    name.textContent = candidate.title;
    const meta = document.createElement("span");
    meta.className = "related-meta";
    const badge = document.createElement("span");
    badge.className = "imdb-badge";
    const info = document.createElement("small");
    const genres = document.createElement("small");
    meta.append(badge, info);
    copy.append(name, meta, genres);
    button.append(art, copy);
    button.addEventListener("click", () => choose(candidate));
    row.append(button);

    const showMetadata = (extra = {}) => {
      const { rating, year, runtime } = extra;
      const score = candidate.rating || rating;
      showRating(badge, score);
      info.textContent = [candidate.year || year, candidate.runtime || runtime].filter(Boolean).join(" · ");
      info.hidden = !info.textContent;
      meta.hidden = badge.hidden && info.hidden;
      const labels = candidate.genres?.length ? candidate.genres
        : extra.genres?.length ? extra.genres : [candidate.genre];
      const distinct = new Map();
      for (const raw of labels) {
        const label = genreName(raw);
        const key = searchKey(label);
        if (key && !distinct.has(key)) distinct.set(key, label);
      }
      genres.textContent = [...distinct.values()].join(" · ");
      genres.hidden = !genres.textContent;
    };
    showMetadata();
    let metadata;
    const loadMetadata = () => metadata ??= previewMetadata(candidate, true).then(record => {
      const extra = addonDetails(record);
      if (button.isConnected) showMetadata(extra);
      return extra;
    });
    const tried = new Set();
    const tryArtwork = (choices, next) => {
      const url = choices.map(raw => makeSource(raw)?.href).find(href => href && !tried.has(href));
      if (!url) { next?.(); return; }
      tried.add(url);
      setArtwork(image, url, () => {
        if (image.isConnected) tryArtwork(choices, next);
      });
    };
    tryArtwork([candidate.background, candidate.art], () => {
      void loadMetadata().then(extra => {
        if (image.isConnected) tryArtwork([extra.background, extra.art]);
      });
    });
    if (!candidate.year || !candidate.rating || !candidate.runtime || !candidate.genres?.length) {
      void loadMetadata();
    }
  }
  row.onkeydown = event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const cards = [...row.children];
    const index = cards.indexOf(event.target);
    if (index < 0) return;
    const columns = Number(getComputedStyle(row).getPropertyValue("--related-columns"));
    const column = index % columns;
    switch (event.key) {
      case "ArrowLeft": moveRelatedFocus(event, column > 0 && cards[index - 1]); break;
      case "ArrowRight": moveRelatedFocus(event, column + 1 < columns && cards[index + 1]); break;
      case "ArrowDown": moveRelatedFocus(event, cards[index + columns]); break;
      case "ArrowUp": moveRelatedFocus(event, index < columns ? previous() : cards[index - columns]); break;
    }
  };
}

function enterRelatedTitles(event, row) {
  if (event.key === "ArrowDown" && !event.defaultPrevented && !event.altKey &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey) moveRelatedFocus(event, row?.firstElementChild);
}

function appendRelatedTitles(entry) {
  addonDetailsPanel.onkeydown = null;
  playingTitle.onkeydown = null;
  const related = relatedAddonTitles(entry);
  if (!related.length) return;
  const section = document.createElement("section");
  section.className = "related-section";
  section.setAttribute("aria-labelledby", "related-heading");
  const heading = document.createElement("h3");
  heading.id = "related-heading";
  heading.className = "related-heading";
  heading.textContent = "Você também pode gostar";
  const row = document.createElement("div");
  section.append(heading, row);
  addonDetailsPanel.append(section);
  renderRelatedTitles(row, related, candidate => {
    const current = sources.get(candidate.key);
    if (current?.addon && current.mode === "vod") void openAddonEntry(current, false);
  }, () => [...addonDetailsPanel.querySelectorAll(".detail-actions button, .detail-actions a")]
    .find(action => action.getClientRects().length && !action.disabled) || playingTitle);
  playingTitle.onkeydown = event => enterRelatedTitles(event, row.isConnected ? row : null);
  addonDetailsPanel.onkeydown = event => {
    if (event.target.closest(".detail-actions")) enterRelatedTitles(event, row);
  };
}

function showAddonDetails(entry) {
  const genres = (entry.genres ?? []).map(genreName);
  const year = addonText(entry.year, 30);
  const parts = [year, entry.runtime, ...genres].filter(Boolean);
  const meta = document.createElement("div");
  meta.className = "title-meta";
  if (entry.rating) {
    const badge = document.createElement("span");
    badge.className = "imdb-badge";
    showRating(badge, entry.rating);
    meta.append(badge);
  }
  if (parts.length) {
    const secondary = document.createElement("small");
    secondary.textContent = parts.join(" · ");
    meta.append(secondary);
  }
  const actions = document.createElement("div");
  actions.className = "detail-actions";
  if (entry.mode === "vod" && typeof isSaved === "function" && typeof toggleSaved === "function") {
    const save = makeButton("");
    const refresh = () => {
      const active = isSaved(entry);
      save.textContent = active ? "✓ Na lista" : "＋ Minha lista";
      save.setAttribute("aria-pressed", String(active));
    };
    save.addEventListener("click", () => { toggleSaved(entry); refresh(); });
    refresh();
    actions.append(save);
  }
  if (entry.trailerId && /^[A-Za-z0-9_-]{11}$/u.test(entry.trailerId)) {
    const trailer = makeExternalSource("Ver trailer no YouTube", "https://www.youtube.com/watch?v=" + entry.trailerId);
    trailer.className = "detail-trailer";
    actions.append(trailer);
  }
  addonDetailsPanel.replaceChildren(meta);
  const description = addonText(entry.description, 2200);
  const descriptionPt = addonText(entry.descriptionPt, 2200);
  if (description || descriptionPt) {
    const synopsis = document.createElement("p");
    const preferred = descriptionPt || description;
    const formattedLive = entry.mode === "live" && /^canal ao vivo(?:\s*[•·]|$)/iu.test(preferred)
      ? preferred.split(/\s*[•·]\s*/u).map(part => addonText(part)).filter(Boolean)
        .map(part => knownGenres.get(searchKey(part)) ?? part).join(" · ")
      : "";
    const localized = formattedLive || descriptionPt;
    synopsis.textContent = localized || description;
    addonDetailsPanel.append(synopsis);
    if (!localized) {
      void translateMetadata(description).then(text => {
        if (text) entry.descriptionPt = text;
        if (synopsis.isConnected && text) synopsis.textContent = text;
      });
    }
  }
  for (const [label, value] of [["Direção", entry.director], ["Elenco", entry.cast]]) {
    if (!value) continue;
    const line = document.createElement("p");
    line.className = "detail-credits";
    const title = document.createElement("strong");
    title.textContent = label;
    line.append(title, document.createTextNode(" " + value));
    addonDetailsPanel.append(line);
  }
  if (actions.childElementCount) addonDetailsPanel.append(actions);
  appendRelatedTitles(entry);
  if (!meta.childElementCount) meta.remove();
  addonDetailsPanel.hidden = !addonDetailsPanel.childElementCount;
}

async function resolveEpisodeSources(entry,id,inline,signal,onProviderProgress) {
  const { manifestUrl, type, streams: ownSpecs } = entry.addon;
  const ownList = playlists.get("all " + manifestUrl.href);
  const inlineStreams = activeAddon(ownList) && Array.isArray(inline)
    ? inline.slice(0, 100).map(stream => ({...stream, manifestUrl})) : [];
  const providerUrls = new Map();
  if (activeAddon(ownList) && supportsAddonResource(ownSpecs, type, id)) {
    providerUrls.set(manifestUrl.href, { url: manifestUrl, specs: ownSpecs });
  }
  // Query every eligible installed provider, up to the app's playlist capacity.
  // The previous hard limit of eight silently skipped the remaining providers.
  for (const list of playlists.values()) {
    if (providerUrls.size >= PLAYLIST_LIMIT) break;
    if (!activeAddon(list) || list.url === manifestUrl.href || !supportsAddonResource(list.streamSpecs, type, id)) continue;
    const url = makeSource(list.url);
    if (url && isAddonManifest(url)) providerUrls.set(url.href, { url, specs: list.streamSpecs });
  }
  // Keep the historical VOD budget: a short per-provider timeout silently hid
  // healthy but slower addons. Each provider remains isolated so one timeout
  // never cancels the other searches.
  const limit = entry.mode === "vod" ? 28_000 : ADDON_PROVIDER_TIMEOUT;
  const providers = [...providerUrls.values()];
  let completedProviders = 0;
  // Publish progress as each independent addon finishes, while retaining every
  // result until the full search settles. This mirrors Nuvio's per-addon search
  // sessions without changing Brisa's automatic quality ranking.
  const results = await Promise.allSettled(providers.map(async ({ url, specs }) => {
    const providerSignal = eitherSignal(signal, AbortSignal.timeout(limit));
    try {
      if (!specs) {
        const manifest = await loadAddonJson(url, providerSignal);
        specs = addonResourceSpecs(manifest, "stream");
        const list = playlists.get(`all ${url.href}`);
        if (list) list.streamSpecs = specs;
      }
      const requestType = addonResourceType(specs, type, id);
      if (!requestType) return [];
      const result = await loadAddonJson(addonResource(url, "stream", requestType, id), providerSignal, "stream");
      return Array.isArray(result?.streams) ? result.streams.slice(0, 100).map(stream => ({ ...stream, manifestUrl: url })) : [];
    } finally {
      completedProviders++;
      try { onProviderProgress?.({ completed: completedProviders, total: providers.length }); } catch {}
    }
  }));
  signal.throwIfAborted();
  const groups = [activeAddon(playlists.get("all " + manifestUrl.href)) ? inlineStreams : []];
  const providerDiagnostics = [];
  results.forEach((result, index) => {
    const providerList = playlists.get("all " + providers[index].url.href);
    const providerName = addonText(providerList?.title, 60) || "Complemento " + (index + 1);
    if (!providerList || !activeAddon(providerList)) return;
    if (result.status === "fulfilled") {
      groups.push(result.value);
      providerDiagnostics.push({ provider: providerName, status: result.value.length ? "success" : "empty",
        receivedSources: result.value.length });
      if (!result.value.length) recordVideoResult(providerList, "Nenhuma fonte para o último título consultado.");
    } else {
      const code = /HTTP (\\d{3})/u.exec(result.reason?.message)?.[1];
      const timedOut = result.reason?.name === "TimeoutError";
      providerDiagnostics.push({ provider: providerName, status: timedOut ? "timeout" : "error",
        http: code ? Number(code) : undefined });
      if (result.reason?.name !== "AbortError") {
        recordVideoResult(providerList, code ? "Consulta de fontes falhou (HTTP " + code + ")."
          : timedOut ? "Tempo esgotado ao consultar fontes." : "Falha na consulta de fontes.");
      }
    }
  });
  const streams = [];
  for (let index = 0; streams.length < 100 && groups.some(group => index < group.length); index++) {
    for (const group of groups) if (group[index] && streams.length < 100) streams.push(group[index]);
  }
  addonDiagnostic("fontes consultadas", { providers: providerUrls.size,
    failedProviders: results.filter(result => result.status === "rejected" && result.reason?.name !== "AbortError").length,
    receivedSources: streams.length, providerResults: providerDiagnostics });
  return {streams,results,providerUrls};
}

async function loadAddonStreams(entry, id, selection, inline, position, autoplay = true) {
  addonStreamRequest?.abort();
  const request = new AbortController();
  addonStreamRequest = request;
  loading(request, "Buscando fontes…");
  const signal = eitherSignal(selection.signal, request.signal);
  httpVideoOptions.hidden = true;
  addonChoices.replaceChildren();
  sourceOptions.open = true;
  const official = entry.mode === "live" && /^espn(?:$|[\s\d(])/iu.test(entry.title)
    ? makeExternalSource("Abrir ESPN no Disney+", "https://www.disneyplus.com/pt-br")
    : null;
  if (official) addonChoices.append(official);
  addonStatus.textContent = "Buscando fontes de vídeo…";
  try {
    const {streams,results,providerUrls} = await resolveEpisodeSources(entry,id,inline,signal, progress => {
      addonStatus.textContent = `Consultando fontes… ${progress.completed}/${progress.total} provedores responderam.`;
    });
    if (signal.aborted) return;
    const supplied = addonSources(streams, entry);
    addonDiagnostic("fontes consultadas", { providers: providerUrls.size,
      failedProviders: results.filter(result => result.status === "rejected" && result.reason?.name !== "AbortError").length,
      receivedSources: streams.length, acceptedSources: supplied.length });
    const isSupport = choice => choice.external && new URL(choice.external).hostname === "livepix.gg";
    const choices = /apoie\s+o\s+canal/iu.test(entry.title) ? supplied : supplied.filter(choice => !isSupport(choice));
    if (!choices.length) {
      const error = results.find(result => result.status === "rejected")?.reason;
      const incompatible = streams.some(stream => stream?.infoHash || stream?.ytId || stream?.behaviorHints?.proxyHeaders);
      addonStatus.textContent = incompatible
        ? "As fontes disponíveis exigem torrent, YouTube ou cabeçalhos do provedor. Procure uma fonte de mídia direta."
        : error?.message && results.every(result => result.status === "rejected")
          ? error.message
          : supplied.some(isSupport) ? "O catálogo enviou a ficha e um link de apoio. A fonte de vídeo está indisponível."
          : "Os complementos instalados não enviaram uma fonte de vídeo para este título.";
      const failed = results.findIndex(result => result.status==="rejected" && result.reason?.name!=="AbortError");
      if (failed >= 0) {
        const cause = results[failed].reason;
        const provider = [...providerUrls.values()][failed];
        const name = addonText(playlists.get("all "+provider.url.href)?.title,60) || "o complemento";
        if (results.every(result => result.status === "rejected") && (cause?.name==="TimeoutError" || cause instanceof TypeError))
          addonStatus.textContent = "Não foi possível obter o vídeo de "+name+". A conexão demorou ou falhou. Tente novamente em instantes.";
        const retry = makeButton("Tentar novamente");
        retry.addEventListener("click",()=>{
          if (!signal.aborted) void loadAddonStreams(entry,id,selection,inline,position,autoplay);
        });
        addonChoices.append(retry);
      }
      if (entry.mode === "vod") {
        const pending = [...playlists.values()].find(list => list.configurationRequired && list.url === entry.addon.manifestUrl.href);
        const setup = addonSetupUrl(pending);
        if (setup && failed < 0) {
          addonStatus.textContent = `Os complementos ativos não enviaram vídeo. Conclua a configuração de ${pending.title} para consultar outras fontes.`;
          addonChoices.append(makeExternalSource(`Configurar ${pending.title}`, setup.href));
          const enterLink = makeButton("Adicionar link configurado");
          enterLink.addEventListener("click", showConfiguredLinkForm);
          addonChoices.append(enterLink);
        }
        if (/^tt\d+(?::|$)/u.test(id)) {
          const url = new URL("https://www.justwatch.com/br/busca");
          url.searchParams.set("q", entry.title.split(" · ")[0]);
          addonChoices.append(makeExternalSource("Consultar onde assistir", url.href));
        }
      }
      return;
    }
    const reload = () => loadAddonStreams(entry, id, selection, inline, session?.position, autoplay);
    if (autoplay) {
      // Preserve the automatic-playback path: speculative probes can reject
      // playable browser streams and delay every source behind remote timeouts.
      for (const choice of choices) if (choice.media) choice.probeStatus = "unknown";
    } else {
      addonStatus.textContent = "Verificando vídeo e compatibilidade das fontes em paralelo…";
      await verifyAddonChoices(choices, signal);
      if (signal.aborted) return;
    }
    const playable = choices.filter(choice => choice.media);
    for (const choice of playable) choice.identityStatus = addonChoiceIdentity(choice, entry);
    // MIME metadata is only a hint: some providers label video HLS as audio/*.
    // Keep these candidates in the automatic queue and validate decoded frames
    // in the actual player instead of discarding them before playback.
    const automatic = playable.filter(choice => choice.rank !== null
      && choice.identityStatus !== "mismatch" && !["unsupported", "unavailable"].includes(choice.probeStatus))
      .sort((a, b) => Number(b.probeStatus === "verified") - Number(a.probeStatus === "verified")
        || b.rank - a.rank);
    const cards = choices.map(choice => {
      const { name, media, external, official } = choice;
      const card = document.createElement("article");
      card.className = "addon-source-card";
      const actions = document.createElement("div");
      actions.className = "addon-source-actions";
      if (external) {
        actions.append(makeExternalSource(official ? name
          : new URL(external).hostname === "livepix.gg" ? "Abrir página de apoio" : `${name} (abrir site)`, external));
      } else {
        const label = choice.audioOnly ? `${name} · Somente áudio`
          : choice.identityStatus === "mismatch" ? `${name} · Outro título?`
            : choice.probeStatus === "unsupported" ? `${name} · Formato incompatível`
              : name === entry.title ? "Reproduzir" : name;
        const button = makeButton(label);
        media.reloadAddonSource = reload;
        media.rejectSource = () => {
          choice.rejected = true;
          card.hidden = true;
          button.setAttribute("aria-pressed", "false");
          return { request, choices: [choice, ...automatic.filter(other => other !== choice && !other.rejected)], index: 0 };
        };
        choice.button = button;
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", () => playAddonSource(choice, null,
          session?.entry.mediaInfo !== entry ? position : session.incomplete ? session.position
            : !video.ended ? video.currentTime || session.position : undefined));
        actions.append(button);
      }
      const details = document.createElement("details");
      details.className = "addon-source-details";
      const summary = document.createElement("summary");
      summary.textContent = "ⓘ Detalhes";
      const body = document.createElement("div");
      body.className = "addon-source-detail-body";
      const addDetail = (label, value) => {
        if (value === undefined || value === null || value === "") return;
        const line = document.createElement("p");
        const strong = document.createElement("strong");
        strong.textContent = label + ": ";
        line.append(strong, document.createTextNode(String(value)));
        body.append(line);
      };
      const list = choice.providerList || media?.providerList;
      let manifestHost = "";
      try { manifestHost = list?.url ? new URL(list.url).hostname : ""; } catch {}
      addDetail("Lista de origem", addonText(list?.title, 100) || "Não identificada");
      addDetail("Complemento", manifestHost || "Origem não informada");
      addDetail("Versão", addonText(list?.info?.version, 40));
      let safeAddress = "";
      try {
        const parsed = new URL(media?.url || external);
        safeAddress = parsed.origin + parsed.pathname + (parsed.search ? " · parâmetros ocultados" : "");
      } catch {}
      addDetail("Endereço da mídia", safeAddress);
      const meta = choice.sourceMeta || {};
      addDetail("MIME declarado pelo complemento", meta.mime);
      addDetail("Codec de vídeo", meta.videoCodec);
      addDetail("Codec de áudio", meta.audioCodec);
      addDetail("Nome do arquivo", meta.filename);
      addDetail("Resolução declarada", meta.declaredHeight ? meta.declaredHeight + "p" : "");
      addDetail("Formato", media?.hls ? "HLS" : media?.dash ? "DASH" : media?.transport || (meta.mime.includes("mp4") ? "HTTP MP4" : "Não identificado"));
      const probeNames = { verified: "Vídeo decodificado", "audio-only": "Somente áudio declarado/confirmado", unsupported: "Formato não suportado", unavailable: "Falha ao carregar", unknown: "Não foi possível confirmar" };
      addDetail("Teste do player", probeNames[choice.probeStatus] || "Não testado");
      addDetail("Resolução decodificada", choice.detectedHeight ? choice.detectedHeight + "p" : "");
      addDetail("Duração detectada", choice.probeResult?.duration > 0 ? Math.round(choice.probeResult.duration) + " segundos" : "");
      const diagnostic = choice.probeResult?.diagnostic;
      if (diagnostic) {
        addDetail("Diagnóstico técnico", diagnostic.message || diagnostic.detail || diagnostic.status);
        if (diagnostic.httpStatus) addDetail("HTTP informado pelo player", diagnostic.httpStatus);
        if (diagnostic.code) addDetail("Código de mídia", diagnostic.code);
      }
      addDetail("Identidade do conteúdo", choice.identityStatus === "match" ? "Metadados compatíveis com o episódio" : choice.identityStatus === "mismatch" ? "Metadados apontam para outro título" : "Não foi possível confirmar");
      details.append(summary, body);
      card.append(actions, details);
      return { card, list, key: list?.url || "unknown:" + (choice.name || "source") };
    });
    const grouped = new Map();
    for (const item of cards) {
      if (!grouped.has(item.key)) grouped.set(item.key, { list: item.list, cards: [] });
      grouped.get(item.key).cards.push(item.card);
    }
    const sections = [];
    for (const group of grouped.values()) {
      const section = document.createElement("section");
      section.className = "addon-source-group";
      const heading = document.createElement("h4");
      heading.textContent = addonText(group.list?.title, 100) || "Lista de origem não identificada";
      const listHost = document.createElement("small");
      try { listHost.textContent = group.list?.url ? new URL(group.list.url).hostname : "Complemento não identificado"; }
      catch { listHost.textContent = "Complemento não identificado"; }
      section.append(heading, listHost, ...group.cards);
      sections.push(section);
    }
    httpVideoOptions.hidden = true;
    addonChoices.replaceChildren(...sections);
    if (official) addonChoices.append(official);
    if (!autoplay && automatic.length && !artworkStage.hidden) {
      const play = makeButton("▶  Assistir");
      play.className = "primary detail-play";
      play.addEventListener("click", () => {
        if (signal.aborted || artworkStage.hidden) return;
        sourceOptions.open = false;
        playAddonSource(automatic[0], { request, choices: automatic, index: 0 }, position);
        screen.scrollIntoView({ block: "nearest" });
      });
      const actions = addonDetailsPanel.querySelector(".detail-actions") || document.createElement("div");
      actions.className = "detail-actions";
      actions.prepend(play);
      if (!actions.isConnected) {
        const related = addonDetailsPanel.querySelector(".related-section");
        addonDetailsPanel.insertBefore(actions, related);
        addonDetailsPanel.hidden = false;
      }
    }
    sourceOptions.open = !automatic.length;
    if (autoplay && automatic.length) {
      const queue = { request, choices: automatic, index: 0 };
      playAddonSource(automatic[0], queue, position);
    } else {
      addonStatus.textContent = automatic.length ? "" : playable.length
        ? playable.every(choice => choice.audioOnly)
          ? "As fontes verificadas contêm somente áudio, sem imagem de vídeo."
          : playable.some(choice => choice.identityStatus === "mismatch")
            ? "Algumas fontes parecem apontar para outro título e foram retiradas da seleção automática. Você pode conferi-las manualmente."
            : "Não foi possível confirmar uma fonte de vídeo compatível. Você ainda pode tentar uma fonte manualmente."
        : choices.some(choice => choice.official) ? "Este canal é exibido no player oficial do provedor."
          : "O complemento enviou apenas links externos para este item.";
    }
  } catch (error) {
    if (!signal.aborted) addonStatus.textContent = error.name === "TimeoutError"
      ? "A fonte demorou demais para responder." : "Não foi possível consultar as fontes deste item.";
  } finally {
    loading(request);
  }
}

function makeExternalSource(label, url) {
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  return link;
}

async function loadEntryMetadata(entry, signal) {
  const { manifestUrl, type, id, metadata } = entry.addon;
  const preview = previewMetadata(entry, true);
  const imdbTitle = /^tt\d+$/u.test(id);
  const lookup = (manifest, requestedType) => requestedType
    ? loadAddonJson(addonResource(manifest, "meta", requestedType, id),
      eitherSignal(signal, AbortSignal.timeout(5000)), "meta").then(result => result?.meta, () => null)
    : Promise.resolve(null);
  const provider = imdbTitle && ["movie", "series"].includes(type) && installedAddonEntry(entry)
    ? lookup(manifestUrl, addonResourceType(metadata, type, id)) : null;
  const [base, extra] = await Promise.all([preview, provider]);
  // Some providers answer any /meta/series request, even for a film. Only
  // request a second type when the original metadata suggests episodes.
  const episodeHint = addonEpisodesFor([{ videos: entry.addon.videos }, base, extra], true).length > 0
    || [base, extra].some(record => isSeriesType(record?.type))
    || /:\d+:\d+$/u.test(entry.addon.defaultVideoId ?? "");
  const checkSeries = type === "movie" && episodeHint;
  const [providerSeriesMeta] = checkSeries ? await Promise.all([
    installedAddonEntry(entry) && episodeHint
      ? lookup(manifestUrl, addonResourceType(metadata, "series", id)) : null,
  ]) : [null];
  const details = extra ? { ...base, ...extra, description: extra.description || base?.description,
    descriptionPtBr: addonDetails(extra).descriptionPt || addonDetails(base).descriptionPt,
    poster: extra.poster || base?.poster, genres: extra.genres?.length ? extra.genres : base?.genres } : base;
  return { details: details ?? providerSeriesMeta, records: [extra, base, providerSeriesMeta] };
}

function episodeNumber(value) {
  const number = typeof value === "number" || (typeof value === "string" && /^\d{1,5}$/u.test(value))
    ? Number(value) : NaN;
  return Number.isInteger(number) && number >= 0 && number <= 99_999 ? number : null;
}

// Providers may supply timestamps in seconds on the episode or the individual stream.
function episodeMarkers(record) {
  const seconds = value => {
    if (typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value)) value = Number(value);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const hints = record.behaviorHints;
  const chapters = Array.isArray(record.chapters) ? record.chapters.slice(0, 200) : [];
  const chapter = pattern => chapters.find(item => pattern.test(searchKey(addonText(item?.type ?? item?.title, 60))));
  const intro = record.intro ?? hints?.intro ?? chapter(/^(intro|opening|abertura)$/u);
  const outro = record.credits ?? hints?.credits ?? chapter(/^(credits|end credits|creditos|creditos finais|outro)$/u);
  const start = seconds(record.introStart ?? hints?.introStart ?? intro?.start ?? 0);
  const end = seconds(record.introEnd ?? hints?.introEnd ?? intro?.end);
  const credits = seconds(record.creditsStart ?? hints?.creditsStart ?? record.outroStart ?? hints?.outroStart ?? outro?.start ?? outro);
  return { intro: start !== null && end > start ? { start, end } : null, credits: credits || null };
}

function addonEpisodesFor(records, requireEpisode = false, base) {
  const byId = new Set();
  const byNumber = new Map();
  const episodes = [];
  function add(record, seasonHint) {
    if (episodes.length >= 2000 || !addonId(record?.id)) return;
    const numbers = /:(\d{1,5}):(\d{1,5})$/u.exec(record.id);
    const season = episodeNumber(record.season ?? record.seasonNumber ?? seasonHint ?? numbers?.[1]);
    const number = episodeNumber(record.episode ?? record.episodeNumber ?? numbers?.[2]);
    if (requireEpisode && season === null && number === null) return;
    const coordinate = season !== null && number !== null ? `${season}:${number}` : null;
    const streams = Array.isArray(record.streams) ? record.streams.slice(0, 100) : [];
    const thumbnail = [record.thumbnail, record.image, record.poster].map(raw => makeSource(raw, base)?.href).find(Boolean);
    const existing = byNumber.get(coordinate);
    if (existing) {
      if (existing.id === record.id && !existing.streams.length && streams.length) existing.streams = streams;
      existing.thumbnail ||= thumbnail;
      existing.name ||= addonTitle(record);
      existing.runtime ??= record.runtime;
      return;
    }
    if (byId.has(record.id)) return;
    const item = { id: record.id, name: addonTitle(record), season, number, streams, thumbnail, runtime: record.runtime, ...episodeMarkers(record) };
    episodes.push(item);
    byId.add(item.id);
    if (coordinate !== null) byNumber.set(coordinate, item);
  }
  for (const record of records) {
    for (const videos of [record?.videos, record?.episodes]) {
      if (Array.isArray(videos)) for (const item of videos.slice(0, 2000)) add(item);
    }
    if (Array.isArray(record?.seasons)) {
      for (const season of record.seasons.slice(0, 200)) {
        const episodes = season?.episodes ?? season?.videos;
        if (Array.isArray(episodes)) {
          for (const item of episodes.slice(0, 2000)) add(item, season.season ?? season.seasonNumber ?? season.number);
        }
      }
    }
  }
  return episodes.sort((a, b) => (a.season ?? Infinity) - (b.season ?? Infinity)
    || (a.number ?? Infinity) - (b.number ?? Infinity) || 0);
}

function renderEpisodes(entry, episodes, preferredId, request, autoplay = true, resumeItem) {
  const series = isSeriesType(entry.addon.type);
  const season = document.createElement("select");
  season.setAttribute("aria-label", "Temporada");
  const select = document.createElement("select");
  select.setAttribute("aria-label", series ? "Episódio" : "Vídeo");
  const confirm = makeButton(series ? "Assistir episódio" : "Assistir vídeo");
  const seasons = new Map();
  episodes.forEach((episode, index) => {
    const key = episode.season;
    if (!seasons.has(key)) seasons.set(key, []);
    seasons.get(key).push(index);
  });
  const episodeKeys = episodes.map(episode => `series:${JSON.stringify([entry.addon.id, episode.id])}`);
  const resumeIndex = series ? episodeKeys.reduce((latest, key, index) => {
    const saved = viewing.get(key);
    return saved && (latest < 0 || saved.updated > viewing.get(episodeKeys[latest]).updated) ? index : latest;
  }, -1) : -1;
  const preferredIndex = episodes.findIndex(episode => episode.id === preferredId);
  const requestedIndex = resumeItem ? episodes.findIndex(episode => episode.id === resumeItem.series?.episodeId
    || Number.isInteger(resumeItem.series?.season) && Number.isInteger(resumeItem.series?.number)
      && episode.season === resumeItem.series.season && episode.number === resumeItem.series.number) : -1;
  const firstRegular = episodes.findIndex(episode => episode.season > 0);
  const first = requestedIndex >= 0 ? requestedIndex
    : resumeIndex >= 0 ? resumeIndex : firstRegular >= 0 ? firstRegular : Math.max(0, preferredIndex);
  const seasonKey = value => String(value ?? "unknown");
  season.append(...[...seasons.keys()].map(value => option(seasonKey(value),
    value === null ? "Outros episódios" : value === 0 ? "Especiais" : `Temporada ${value}`)));
  const label = index => {
    const { name, number } = episodes[index];
    if (!series) return name || `Vídeo ${index + 1}`;
    const episodeLabel = `Episódio ${number ?? index + 1}`;
    return name && name !== episodeLabel ? `${episodeLabel} · ${name}` : episodeLabel;
  };
  const syncSelect = index => {
    const key = episodes[index].season;
    season.value = seasonKey(key);
    select.replaceChildren(...seasons.get(key).map(value => option(value, label(value))));
    for (const option of select.options) {
      if (watched.has(episodeKeys[Number(option.value)])) option.textContent = "✓ " + option.textContent;
    }
    select.value = String(index);
  };
  season.addEventListener("change", () => syncSelect(seasons.get(season.value === "unknown" ? null : Number(season.value))[0]));
  const describe = (index,tvKey) => {
    const episode = episodes[index];
    const title = episode.season === null ? label(index) : `T${episode.season} · ${label(index)}`;
    const episodeContext = series ? { episode, episodes, index, choose:play, describe, syncSelect, tvKey, historyKey: episodeKeys[index],
      resume: { title: entry.title, id: entry.addon.id, episodeId: episode.id,
        origin: entry.addon.manifestUrl.origin, providerId: playlists.get("all " + entry.addon.manifestUrl.href)?.providerId },
      advance: index + 1 < episodes.length ? key => play(index + 1, 0, key) : null,
      nextLabel: index + 1 < episodes.length ? label(index + 1) : "" } : null;
    return { ...entry, title: `${entry.title} · ${title}`, episodeContext };
  };
  const play = (index, position, tvKey) => {
    if (request.signal.aborted || !episodes[index]) return;
    syncSelect(index);
    episodeMenu.open = false;
    cancelNextEpisode(session, true);
    if (session) detach();
    const episode = episodes[index];
    const mediaInfo = describe(index,tvKey);
    playingTitle.textContent = mediaInfo.title;
    artworkStage.hidden = false;
    video.hidden = true;
    mediaActions.hidden = true;
    closePreview.hidden = false;
    stopButton.hidden = true;
    status("");
    refreshEpisodeButtons();
    return loadAddonStreams(mediaInfo, episode.id, request, episode.streams, position);
  };
  confirm.addEventListener("click", () => {
    if (tvRequest?.playing && tvSeries(tvRequest)?.episodes === episodes)
      return void changeTvEpisode(tvRequest,Number(select.value));
    void play(Number(select.value));
  });
  if (series && (seasons.size > 1 || !seasons.has(null))) addonEpisodes.append(season);
  addonEpisodes.append(select, confirm);
  syncSelect(first);
  autoplayNextLabel.hidden = !series;
  if (series && autoplay) void play(first, requestedIndex >= 0 ? resumeItem.position : undefined);
  else if (series) {
    sourceOptions.open = false;
    addonStatus.textContent = "Escolha um episódio para assistir.";
  }
  else addonStatus.textContent = "Escolha um vídeo.";
}

function introTarget(state) {
  const episode = state?.entry.mediaInfo?.episodeContext?.episode;
  if (!episode || state.failed || state.seekable === false || state.fromRoom || !get("shared-controls").hidden) return null;
  const intro = state.entry.markers?.intro ?? episode.intro;
  return intro && intro.end < video.duration && video.currentTime >= intro.start && video.currentTime < intro.end
    ? intro.end : null;
}

skipIntro.addEventListener("click", () => {
  const end = introTarget(session);
  if (end !== null) video.currentTime = end;
  skipIntro.hidden = true;
});

function updateEpisodePrompts(state) {
  if (rejectIncompleteVideo(state)) return;
  const context = state.entry.mediaInfo?.episodeContext;
  if (!context) return;
  const remaining = video.duration - video.currentTime;
  const credits = state.entry.markers?.credits ?? context.episode.credits;
  const marked = credits > 0 && credits < video.duration;
  const nearEnd = marked ? video.currentTime >= credits : remaining <= NEXT_EPISODE_DELAY / 1000;
  skipIntro.hidden = nearEnd || introTarget(state) === null;
  if (!nearEnd && !video.ended) {
    if (!nextEpisodePrompt.hidden) cancelNextEpisode(state);
    return;
  }
  if (video.paused || !Number.isFinite(video.duration) || !context.advance || context.cancelled
      || state.failed || state.fromRoom || !get("shared-controls").hidden) return;
  // Without a cue, offer manual advance early but never skip the ending automatically.
  if (autoplayNextSetting.checked && (marked || remaining <= NEXT_EPISODE_DELAY / 1000)) {
    scheduleNextEpisode(state, !marked);
  } else {
    if (state.nextEpisodeTimer) cancelNextEpisode(state);
    get("next-episode-title").textContent = context.nextLabel;
    nextEpisodeTime.textContent = "";
    nextEpisodePrompt.hidden = false;
  }
}

function refreshEpisodeButtons() {
  const context = get("shared-controls").hidden ? session?.entry.mediaInfo?.episodeContext : null;
  if (!context) skipIntro.hidden = true;
  episodeMenu.hidden = !context || !fullscreenElement();
  if (episodeMenu.hidden) episodeMenu.open = false;
  restartEpisode.hidden = !context;
  restartEpisode.disabled = !session?.metadataLoaded || session.seekable === false || Boolean(session?.failed);
  get("previous-episode").hidden = !(context?.index > 0);
  nextEpisode.hidden = !context?.advance;
}

function cancelNextEpisode(state, keepCancelled = false) {
  if (state) {
    clearInterval(state.nextEpisodeTimer);
    state.nextEpisodeTimer = undefined;
    const context = state.entry.mediaInfo?.episodeContext;
    if (keepCancelled && context) context.cancelled = true;
  }
  nextEpisodePrompt.hidden = true;
}

function scheduleNextEpisode(state, waitForEnd = false) {
  if (rejectIncompleteVideo(state)) return;
  if (tvRequest?.playing && tvRequest.state === state) return;
  const context = state.entry.mediaInfo?.episodeContext;
  if (session !== state || state.fromRoom || !get("shared-controls").hidden || state.failed || !context?.advance
      || !autoplayNextSetting.checked || context.cancelled || state.nextEpisodeTimer) return;
  const end = performance.now() + NEXT_EPISODE_DELAY;
  const mediaEnd = video.ended ? null : video.currentTime + NEXT_EPISODE_DELAY/1000;
  const remainingTime = () => waitForEnd ? video.ended ? 0 : Math.max(1, Math.ceil(video.duration - video.currentTime))
    : mediaEnd === null ? Math.ceil((end - performance.now()) / 1000) : video.ended ? 0 : Math.ceil(mediaEnd - video.currentTime);
  state.nextEpisodeWaitsForEnd = waitForEnd;
  get("next-episode-title").textContent = context.nextLabel;
  nextEpisodeTime.textContent = String(remainingTime());
  nextEpisodePrompt.hidden = false;
  state.nextEpisodeTimer = setInterval(() => {
    if (session !== state || !get("shared-controls").hidden) {
      cancelNextEpisode(state, true);
      return;
    }
    if (rejectIncompleteVideo(state)) return;
    const remaining = remainingTime();
    if (remaining > 0) {
      nextEpisodeTime.textContent = String(remaining);
      return;
    }
    cancelNextEpisode(state);
    context.advance();
  }, 250);
}

restartEpisode.addEventListener("click", () => {
  const state = session;
  if (tvRequest?.playing) return void changeTvEpisode(tvRequest,tvSeries(tvRequest)?.index);
  if (!state?.entry.mediaInfo?.episodeContext || !get("shared-controls").hidden || state.failed || !state.metadataLoaded) return;
  cancelNextEpisode(state);
  state.entry.mediaInfo.episodeContext.cancelled = false;
  if (state.historyKey && viewing.delete(state.historyKey)) persistViewing();
  video.currentTime = 0;
  beginPlayback(state);
});
function advanceEpisode() {
  if (tvRequest?.playing) return void changeTvEpisode(tvRequest,tvSeries(tvRequest)?.index+1);
  if (get("shared-controls").hidden) session?.entry.mediaInfo?.episodeContext?.advance?.();
}
get("previous-episode").addEventListener("click", () => {
  const context = session?.entry.mediaInfo?.episodeContext;
  if (!get("shared-controls").hidden || !(context?.index > 0)) return;
  if (tvRequest?.playing) return void changeTvEpisode(tvRequest,context.index-1);
  context.choose(context.index-1,0);
});
nextEpisode.addEventListener("click", advanceEpisode);
get("next-episode-now").addEventListener("click", advanceEpisode);
get("cancel-next-episode").addEventListener("click", () => {
  cancelNextEpisode(session, true);
  (nextEpisode.hidden ? mediaPlay : nextEpisode).focus({ preventScroll: true });
});
autoplayNextSetting.addEventListener("change", () => {
  try { localStorage.setItem(accountStorageKey(NEXT_EPISODE_KEY), autoplayNextSetting.checked ? "on" : "off"); notifyAccountLibraryChanged(); } catch {}
  if (!autoplayNextSetting.checked) cancelNextEpisode(session);
});

async function openAddonEntry(entry, autoplay = true, resumeItem) {
  const request = showAddonSources(entry);
  get("featured").hidden = true;
  loading(request, "Preparando vídeo…");
  const { type, id, defaultVideoId, videos } = entry.addon;
  const isChannel = ["tv", "channel"].includes(type);
  addonStatus.textContent = type === "series" ? "Carregando episódios…" : "Buscando fontes de vídeo…";
  try {
    // Live channels already have their identity from the catalogue. Do not block
    // playback on optional title metadata endpoints: some live providers do not
    // implement the metadata resource and the Watch button must still resolve streams.
    if (entry.mode === "live") {
      await loadAddonStreams(entry, isChannel ? id : defaultVideoId ?? id, request, undefined, undefined, autoplay);
      return;
    }
    const { details: meta, records } = await loadEntryMetadata(entry, request.signal);
    if (request.signal.aborted) return;
    if (meta) {
      const fields = addonDetails(meta, entry.addon.manifestUrl);
      const identityMeta = [meta, ...records].find(record => record && addonCanonicalIdentity(record, type, id) !== type + ":" + id);
      fields.identity = addonCanonicalIdentity(identityMeta ?? meta, type, id);
      for (const record of records) {
        if (!record || record === meta) continue;
        const fallback = addonDetails(record, entry.addon.manifestUrl);
        for (const key of ["runtime", "director", "cast", "trailerId", "scene", "background", "art", "rating", "year"]) {
          fields[key] ||= fallback[key];
        }
        if (!fields.genres.length) fields.genres = fallback.genres;
      }
      for (const [field, value] of Object.entries(fields)) {
        if (value && (!Array.isArray(value) || value.length) && (field !== "art" || !entry.art)) entry[field] = value;
      }
      catalogMetadata.delete(entry);
      if (!artworkStage.hidden) renderTitleArtwork(entry);
      showAddonDetails(entry);
    }
    const preferredId = addonId(meta?.behaviorHints?.defaultVideoId) ? meta.behaviorHints.defaultVideoId : defaultVideoId;
    const allRecords = [{ videos }, ...records];
    const series = isSeriesType(type) || records.some(record => isSeriesType(record?.type))
      || addonEpisodesFor(allRecords, true).length > 0;
    const episodes = addonEpisodesFor(allRecords, false, entry.addon.manifestUrl)
      .filter(episode => !series || episode.id !== id);
    if (series) {
      const requestedId = resumeItem?.series?.episodeId;
      if (addonId(requestedId) && requestedId !== id && !episodes.some(episode => episode.id === requestedId)) {
        episodes.push(...addonEpisodesFor([{ videos: [{ id: requestedId }] }]));
      }
      if (!episodes.length && preferredId && preferredId !== id) {
        episodes.push(...addonEpisodesFor([{ videos: [{ id: preferredId }] }]));
      }
      if (!episodes.length) {
        addonStatus.textContent = "O complemento não enviou episódios para esta série.";
        return;
      }
      const seriesEntry = type === "series" ? entry : { ...entry, addon: { ...entry.addon, type: "series" } };
      renderEpisodes(seriesEntry, episodes, preferredId, request, autoplay, resumeItem);
      return;
    }
    const first = episodes.find(episode => episode.id === preferredId) ?? episodes[0];
    if (type === "movie" || episodes.length < 2) {
      await loadAddonStreams(entry, first?.id ?? preferredId ?? id, request, first?.streams, resumeItem?.position, autoplay);
    } else {
      renderEpisodes(entry, episodes, preferredId, request, autoplay);
    }
  } catch (error) {
    if (!request.signal.aborted) {
      addonStatus.textContent = type === "series"
        ? "Não foi possível consultar os episódios. Verifique sua conexão e tente novamente."
        : "Não foi possível consultar as fontes deste item. Verifique sua conexão e tente novamente.";
      const retry = makeButton("Tentar novamente");
      retry.addEventListener("click", () => {
        if (!request.signal.aborted) void openAddonEntry(entry, autoplay, resumeItem);
      });
      addonChoices.replaceChildren(retry);
      console.warn("Brisa Play: falha ao preparar conteúdo do complemento", error);
    }
  } finally {
    loading(request);
  }
}

function roomAddonDescriptor() {
  const entry = session?.entry;
  const item = entry?.mediaInfo;
  const addon = item?.addon;
  // A selected add-on stream is shareable by identity even when its provider list is
  // no longer present/active in the local playlist registry. Never fall back to its
  // temporary stream URL just because the provider metadata is unavailable.
  const list = addon?.manifestUrl && playlists.get("all " + addon.manifestUrl.href);
  if (!entry || !addon || !addonId(addon.id) || !addonType(addon.type)) return null;
  const episode = item.episodeContext?.episode;
  const season = episodeNumber(episode?.season);
  const number = episodeNumber(episode?.number);
  return {
    kind: "addon", providerId: addonId(list?.providerId) ? list.providerId : null,
    type: addon.type, id: addon.id, contentKey: item.identity || addon.type + ":" + addon.id,
    episodeId: addonId(episode?.id) ? episode.id : null,
    season, episode: number, mode: entry.mode, title: entry.title,
  };
}

function roomAddonMatches(source) {
  const current = roomAddonDescriptor();
  if (!current || source?.kind !== "addon" || current.contentKey !== (source.contentKey || source.type + ":" + source.id)) return false;
  if (Number.isInteger(source.season) && Number.isInteger(source.episode)
      && Number.isInteger(current.season) && Number.isInteger(current.episode))
    return current.season === source.season && current.episode === source.episode;
  return current.episodeId === (source.episodeId ?? null);
}

async function openRoomAddon(source, position = 0) {
  const contentKey = source?.contentKey || (addonType(source?.type) && addonId(source?.id) ? source.type + ":" + source.id : "");
  if (source?.kind !== "addon" || !addonType(source.type) || !addonId(source.id)
      || !addonId(contentKey) || contentKey.length > 700
      || source.episodeId != null && !addonId(source.episodeId)
      || source.season != null && !Number.isInteger(source.season)
      || source.episode != null && !Number.isInteger(source.episode)) {
    throw new Error("A identificação compartilhada do conteúdo é inválida.");
  }
  const canonical = /^(?:imdb:(tt\d{5,12})|tmdb:(?:movie|series):(\d{1,12})|tvdb:(?:movie|series):(\d{1,12}))$/u.exec(contentKey);
  const resolvedId = canonical?.[1] || canonical?.[2] || canonical?.[3] || source.id;
  const localEntries = [...sources.values()].filter(item => item.addon?.type === source.type
    && item.addon?.manifestUrl?.href && (item.identity === contentKey || item.addon?.id === source.id
      || item.addon?.id === resolvedId));
  const localLists = localEntries.flatMap(entry => [...(entry.playlists ?? [])]
    .map(key => playlists.get(key)).filter(item => activeAddon(item)));
  const installed = [...new Set([...localLists, ...playlists.values()])]
    .filter(item => activeAddon(item) && makeSource(item.url));
  async function prepareAddon(candidate) {
    const url = makeSource(candidate?.url);
    if (!url) return null;
    if (!candidate.addon) {
      const manifest = await loadAddonJson(url, AbortSignal.timeout(8000));
      const streams = addonResourceSpecs(manifest, "stream");
      const metadata = addonResourceSpecs(manifest, "meta");
      candidate.providerId ||= addonId(manifest.id) ? manifest.id : undefined;
      candidate.streamSpecs = streams;
      candidate.addon = { catalogs: addonCatalogs(manifest), index: -1, catalogUrl: url, streams, metadata };
    }
    return url;
  }
  let list = null;
  let manifestUrl = null;
  if (canonical) {
    // The host provider is only a preference. Every provider must prove the same canonical title.
    const preferred = installed.filter(item => item.providerId === source.providerId);
    const candidates = [...new Set([...preferred, ...installed.filter(item => item.providerId !== source.providerId)])];
    for (const candidate of candidates) {
      try {
        const url = await prepareAddon(candidate);
        if (!url) continue;
        const metaType = addonResourceType(candidate.addon.metadata, source.type, resolvedId);
        if (!metaType) continue;
        const result = await loadAddonJson(addonResource(url, "meta", metaType, resolvedId),
          AbortSignal.timeout(6500), "meta");
        const meta = result?.meta ?? result;
        if (addonCanonicalIdentity(meta, source.type, resolvedId) !== contentKey) continue;
        list = candidate;
        manifestUrl = url;
        break;
      } catch {
        // A provider that cannot resolve this canonical ID is skipped without exposing its URL.
      }
    }
  } else {
    list = installed.find(item => item.providerId === source.providerId)
      ?? localLists.find(item => item.url && makeSource(item.url));
    if (list) manifestUrl = await prepareAddon(list);
  }
  if (!list || !manifestUrl) throw new Error(canonical
    ? "Nenhum complemento ativo conseguiu confirmar este título pelo identificador IMDb/TMDb/TVDb. Confira os complementos instalados."
    : "Nenhum complemento local corresponde a esta fonte. Sem um identificador IMDb/TMDb/TVDb, não é seguro escolher outro título apenas pelo nome.");

  const existing = [...sources.values()].find(item => item.addon?.type === source.type
    && item.addon?.manifestUrl?.href === manifestUrl.href
    && (item.identity === contentKey || item.addon?.id === source.id || item.addon?.id === resolvedId));
  const entry = existing ?? {
    key: JSON.stringify([manifestUrl.href, source.type, resolvedId]), title: source.title,
    mode: source.mode, addon: {
      manifestUrl, catalogUrl: list.addon.catalogUrl ?? manifestUrl, type: source.type, id: resolvedId,
      declaration: "", streams: list.streamSpecs ?? list.addon.streams ?? [],
      metadata: list.addon.metadata ?? [], defaultVideoId: undefined, videos: [],
    },
  };
  const series = Number.isInteger(source.season) && Number.isInteger(source.episode)
    ? { season: source.season, number: source.episode }
    : source.episodeId && existing?.addon?.id === source.id ? { episodeId: source.episodeId } : undefined;
  await openAddonEntry({ ...entry, title: source.title, mode: source.mode }, true,
    { position: Number.isFinite(position) ? Math.max(0, position) : 0, ...(series && { series }) });
}

globalThis.brisaRoomMedia = Object.freeze({
  describe: roomAddonDescriptor,
  matches: roomAddonMatches,
  open: openRoomAddon,
  state() {
    const remote = tvRequest?.playing && tvRequest.state === session;
    return { position: remote ? tvRequest.seconds : video.currentTime,
      paused: remote ? tvRequest.paused : video.paused, remote, receiver: remote && tvRequest.receiver };
  },
  control(action, position) {
    if (!tvRequest?.playing || tvRequest.state !== session
        || !["pause", "resume", "back", "forward", "seek"].includes(action)) return Promise.resolve(false);
    if (action === "seek" && tvRequest.receiver && Number.isFinite(position))
      return Promise.resolve(remoteCommand(tvRequest, "seek", position));
    if (action === "seek") action = position < tvRequest.seconds ? "back" : "forward";
    return controlTv(tvRequest, action);
  },
  async sync(source, position, paused) {
    const request = tvRequest;
    if (!request?.playing || request.state !== session) return false;
    if (source?.kind === "addon") {
      const current = roomAddonDescriptor();
      const context = tvSeries(request);
      if (current && context && current.contentKey === (source.contentKey || source.type + ":" + source.id)
          && (current.episodeId !== source.episodeId || current.season !== source.season || current.episode !== source.episode)) {
        const index = context.episodes.findIndex(episode => episode.id === source.episodeId
          || Number.isInteger(source.season) && Number.isInteger(source.episode)
            && episode.season === source.season && episode.number === source.episode);
        if (index >= 0) return changeTvEpisode(request, index);
        return false;
      }
    }
    if (request.paused !== paused) {
      if (!await controlTv(request, paused ? "pause" : "resume")) return false;
    }
    if (source?.mode === "vod" && Number.isFinite(position)
        && Math.abs(request.seconds - position) > (request.receiver ? 2 : 8)) {
      if (request.receiver) return remoteCommand(request, "seek", position);
      return controlTv(request, position < request.seconds ? "back" : "forward");
    }
    return true;
  },
});

function removePlaylistEntries(key, retain = new Set()) {
  for (const entry of sources.values()) {
    if (!entry.playlists?.has(key) || retain.has(entry.key)) continue;
    entry.playlists.delete(key);
    if (!entry.playlists.size && !entry.direct) sources.delete(entry.key);
  }
}

function sameProvider(first, second) {
  const firstUrl = makeSource(first?.url);
  const secondUrl = makeSource(second?.url);
  if (!firstUrl || !secondUrl || !isAddonManifest(firstUrl) || !isAddonManifest(secondUrl)
      || firstUrl.origin !== secondUrl.origin) return false;
  return isBestCine(firstUrl) || Boolean(first.providerId && first.providerId === second.providerId);
}

function hasPlaylistRoom(list, replacements = []) {
  return playlists.has(list.key) || replacements.length > 0 || playlists.size < PLAYLIST_LIMIT;
}

function importEntries(entries, list, append = false) {
  if (append) entries = entries.filter(entry => sources.get(entry.key)?.catalogOnly || !sources.get(entry.key)?.playlists?.has(list.key));
  if (!entries.length && !list.addon && !list.configurationRequired) {
    feedback("A lista está vazia ou não contém endereços de mídia compatíveis.", true);
    return;
  }
  const related = list.addon && !append ? [...playlists.values()].filter(item =>
    item.key !== list.key && sameProvider(list, item)) : [];
  const active = list.configurationRequired && related.find(item => !item.configurationRequired);
  if (active) {
    updatePlaylistOptions(active.key);
    showLibrary("mine");
    void openSavedPlaylist(active);
    feedback(`${list.title} já tem um link configurado neste perfil.`);
    return;
  }
  const replacements = list.configurationRequired ? [] : related.filter(item =>
    item.configurationRequired || isBestCine(makeSource(list.url)));
  if (!hasPlaylistRoom(list, replacements)) {
    feedback("Remova uma lista antes de adicionar outra. O perfil aceita até 24 listas.", true);
    return;
  }
  for (const item of replacements) {
    removePlaylistEntries(item.key);
    playlists.delete(item.key);
  }
  if (!append && !list.addon) removePlaylistEntries(list.key, new Set(entries.map(entry => entry.key)));
  if (!append && list.addon) {
    // Switching the editor must never evict a sibling catalog from the shared library.
    for (const entry of sources.values()) if (entry.playlists?.has(list.key)) entry.catalogOnly = true;
  }
  let count = 0;
  for (const entry of entries) {
    const record = sources.get(entry.key);
    if (!record && sources.size >= SOURCE_LIMIT) continue;
    if (record && !entry.addon) {
      record.playlists ??= new Set();
      record.playlists.add(list.key);
    } else {
      entry.playlists = new Set([list.key]);
      if (record?.catalogThemes && entry.catalogThemes) {
        for (const [key,label] of record.catalogThemes) entry.catalogThemes.set(key,label);
        for (const id of record.catalogIds) entry.catalogIds.add(id);
        if (isNovel(record)) entry.novela = true;
      }
      sources.set(entry.key, entry);
    }
    count++;
  }
  list.loaded = true;
  if (!count && append) list.addon.next = null;
  list.syncOwner ??= playlists.get(list.key)?.syncOwner;
  playlists.set(list.key, list);
  if (append) {
    listLimit += LIST_BATCH_SIZE;
    renderList(false,true);
    feedback("");
    return;
  }
  const retryTitle = selectedAddonEntry && !list.configurationRequired && isBestCine(makeSource(list.url))
    ? selectedAddonEntry : null;
  const previousList = playlists.has(playlistFilter.value) ? playlistFilter.value : list.key;
  if (!retryTitle && playlistFilter.value !== list.key) resetRefinements();
  updatePlaylistOptions(retryTitle ? previousList : list.key);
  showLibrary("mine");
  if (!retryTitle) setMode(list.mode);
  if (!savePlaylists()) {
    feedback("A lista foi carregada, mas não pôde ser guardada neste perfil.", true);
    return;
  }
  if (list.configurationRequired) {
    feedback(`${list.title} foi adicionado. Abra a configuração para ativar as fontes.`);
    return;
  }
  if (retryTitle) {
    void openAddonEntry(retryTitle);
    return;
  }
  if (list.addon?.providerOnly) {
    feedback("Complemento de fontes instalado.");
    return;
  }
  const suffix = entries.length >= SOURCE_LIMIT || count < entries.length ? " Limite de 20.000 fontes atingido." : "";
  const label = list.addon ? (count === 1 ? "item no catálogo" : "itens no catálogo")
    : (count === 1 ? "fonte disponível" : "fontes disponíveis");
  feedback(`${count.toLocaleString("pt-BR")} ${label}.${suffix}`, !count && !list.addon);
}

async function importRemote(url, mode, saved, addonIndex, offset = 0, query = "") {
  const ticket = ++loadTicket;
  activeImport?.abort();
  const request = new AbortController();
  activeImport = request;
  const addon = isAddonManifest(url);
  if(addon && playlists.get("all "+url.href)?.disabled){
    activeImport=null;
    feedback("Ative a fonte na central de complementos antes de carregá-la.",true);
    return;
  }
  feedback(addon ? "Carregando catálogo do complemento…" : "Carregando lista…");
  try {
    if (addon) {
      const { entries, list } = await loadAddonCatalog(url, request.signal, saved, addonIndex, offset, query);
      if (offset && saved?.addon?.manualSearch) list.addon.manualSearch = saved.addon.manualSearch;
      if (query && !offset && saved?.addon && loadTicket === ticket) {
        const catalogs = saved.addon.catalogs;
        const alternate = catalogs.findIndex((item, i) => i !== addonIndex && item.searchable && isSeriesType(item.type));
        if (alternate >= 0 && !entries.some(item => isSeriesType(item.addon.type) && searchKey(item.title) === searchKey(query))) {
          try {
            const extra = await loadAddonCatalog(url, request.signal, saved, alternate, 0, query);
            const seen = new Set(entries.map(item => item.key));
            entries.push(...extra.entries.filter(item => !seen.has(item.key)).slice(0, SOURCE_LIMIT - entries.length));
          } catch (error) {
            if (request.signal.aborted) throw error;
          }
        }
      }
      if (loadTicket === ticket) {
        importEntries(entries, list, offset > 0);
        const typedUrl = makeSource(address.value.trim().replace(/^stremio:\/\//iu, "https://"));
        if (typedUrl?.href === url.href) address.value = "";
      }
      return;
    }
    const { text, base } = await loadPlaylist(url, request.signal);
    if (loadTicket !== ticket) return;
    const filename = url.pathname.split("/").pop()?.replace(/\.(?:m3u8?|pls|xspf)$/iu, "");
    const list = saved ?? { key: `${mode} ${url.href}`, title: filename && filename !== "index" ? filename : url.hostname, mode, url: url.href };
    importEntries(parsePlaylist(text, base, mode), list);
  } catch (error) {
    if (loadTicket === ticket) feedback(sourceError(error),true);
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
  const input = address.value.trim().replace(/^stremio:\/\//iu, "https://");
  const url = makeSource(input, undefined, true);
  if (!url) {
    feedback("Use um link HTTP, HTTPS ou stremio://, sem usuário e senha no endereço.", true);
    return;
  }
  const mode = contentType.value;
  if (event.submitter?.value === "list" || /\.(?:m3u|pls|xspf)$/iu.test(url.pathname) || isAddonManifest(url)) {
    if (url.protocol === "http:") url.protocol = "https:";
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
    if (!entries.length || !hasPlaylistRoom(list)) {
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
    const index = Number(addonCatalog.value);
    resetRefinements();
    void importRemote(url, list.mode, list, index);
  }
});
const listDialog = get("list-dialog");
const listUrl = get("list-url");
let inspectedList = null;

function displayListUrl(show) {
  listUrl.value = show ? inspectedList.url : "";
  listUrl.hidden = !show;
  get("reveal-list").textContent = show ? "Ocultar URL" : "Mostrar URL";
  get("reveal-list").setAttribute("aria-expanded", String(show));
}

function inspectList(removing,list=playlists.get(playlistFilter.value)) {
  if (!list || listDialog.open) return;
  inspectedList = list;
  const remote = !list.local && Boolean(list.url);
  get("list-heading").textContent = removing ? "Remover lista?" : "URL de instalação";
  get("list-message").textContent = removing
    ? `Remover “${list.title}” deste perfil? ${remote ? "Copie a URL antes de remover para poder reinstalar a lista." : "O arquivo original será mantido."}`
    : list.title;
  get("list-address").hidden = !remote;
  get("confirm-list").hidden = !removing;
  get("cancel-list").textContent = removing ? "Cancelar" : "Fechar";
  get("copy-result").textContent = "";
  displayListUrl(false);
  listDialog.showModal();
}

get("list-info").addEventListener("click", () => inspectList(false));
get("remove-list").addEventListener("click", () => inspectList(true));
get("cancel-list").addEventListener("click", () => listDialog.close());
listDialog.addEventListener("close", () => {
  if (listDialog.open) return;
  displayListUrl(false);
  inspectedList = null;
});
get("reveal-list").addEventListener("click", () => displayListUrl(listUrl.hidden));
get("copy-list").addEventListener("click", async () => {
  const list = inspectedList;
  if (!list?.url) return;
  try {
    await navigator.clipboard.writeText(list.url);
    if (inspectedList === list) get("copy-result").textContent = "URL copiada.";
  } catch {
    if (inspectedList !== list || !listDialog.open) return;
    displayListUrl(true);
    listUrl.select();
    get("copy-result").textContent = "Pressione Ctrl+C para copiar a URL selecionada.";
  }
});
get("confirm-list").addEventListener("click", async () => {
  const list = inspectedList;
  if (!list || !listDialog.open || get("confirm-list").hidden) return;
  listDialog.close();
  const key = list.key;
  if (playlists.get(key) !== list) {
    feedback("A lista mudou. Confira a seleção antes de remover.", true);
    return;
  }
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
  addonHub.refresh();
  updatePlaylistOptions();
  saveLibraryView();
  renderList(true);
  const saved = savePlaylists();
  feedback(saved ? "Lista removida." : "Não foi possível guardar a remoção neste perfil.", !saved);
});

const videoFile = get("video-file");
function mediaBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

async function convertLocalFile(state, mode, autoplay) {
  const bridge = globalThis.chrome?.webview;
  const {file, local} = state.entry;
  const {signal} = state.events;
  if (!bridge || !local || !(file instanceof File) || !file.size || file.size > 4 * 1024 ** 3) {
    fail(state, "Selecione um vídeo local de até 4 GiB.", false);
    return;
  }
  const errors = {
    missing: "FFmpeg não encontrado. Verifique se ffmpeg.exe está no PATH do Windows e reinicie o Brisa.",
    spawn: "Não foi possível iniciar o FFmpeg instalado.",
    busy: "Outra conversão está em andamento. Aguarde e tente novamente.",
    disk: "Não foi possível gravar o arquivo temporário. Confira o espaço disponível.",
    limit: "O vídeo ultrapassou o limite de 4 GiB para conversão.",
    read: "Não foi possível ler o arquivo selecionado. Abra o vídeo novamente.",
    remux: "O FFmpeg não conseguiu remontar o MP4. Tente converter para H.264 e AAC.",
    transcode: "A conversão falhou. Confira o arquivo, o espaço livre e o suporte do FFmpeg a libx264 e AAC.",
    timeout: "O preparo do arquivo excedeu o tempo permitido.",
  };
  const id = ++mp4Serial;
  const token = tvSecret();
  const transcode = mode === "transcode";
  state.stopConversion = () => bridge.postMessage({brisaTransport:"convertstop", id});
  signal.addEventListener("abort", state.stopConversion, {once:true});
  let sent = 0, running = false, percent = -1;
  try {
    bridge.postMessage({brisaTransport:"convert", id, token, size:file.size, transcode});
    while (!signal.aborted && !state.failed) {
      const response = await fetch("/player-convert?id=" + id, {signal, cache:"no-store", credentials:"omit", redirect:"error"});
      const reply = await response.json();
      if (signal.aborted || state.failed) return;
      if (reply === null) {
        await new Promise(resolve => setTimeout(resolve, running ? 600 : 15));
      } else if (reply?.offset === sent && sent < file.size && !running) {
        const progress = Math.floor(sent * 100 / file.size);
        if (progress !== percent) {
          percent = progress;
          status("Preparando cópia temporária… " + percent + "%");
        }
        const bytes = new Uint8Array(await file.slice(sent, sent + 524288).arrayBuffer());
        if (signal.aborted || state.failed) return;
        if (!bytes.length) throw Error();
        bridge.postMessage({localBytes:mediaBase64(bytes), id, offset:sent});
        sent += bytes.length;
      } else if (reply?.running && sent === file.size) {
        running = true;
        const label = transcode ? "Convertendo para H.264 e AAC…" : "Remontando o MP4…";
        loading(state, label);
        status(label + " Use Parar para cancelar.");
      } else if (running && typeof reply?.address === "string") {
        const route = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/([0-9a-f]{48})\.mp4$/u.exec(reply.address);
        if (!route || Number(route[1]) > 65535 || route[2] !== token) throw Error();
        state.converting = false;
        get("local-remux").disabled = get("local-transcode").disabled = false;
        refreshPlaybackButtons();
        video.src = reply.address;
        if (autoplay) beginPlayback(state);
        return;
      } else {
        fail(state, errors[reply?.error] || "Não foi possível preparar o vídeo temporário.", false);
        return;
      }
    }
  } catch {
    if (!signal.aborted) fail(state, running ? "A conversão foi interrompida." : errors.read, false);
  }
}

for (const mode of ["remux", "transcode", "original"]) {
  get("local-" + mode).addEventListener("click", () => {
    if (!session?.entry.local || !session.entry.file || session.fromRoom) return;
    const position = session.restoring || session.failed ? session.position : video.currentTime;
    start(session.entry, position, 0, true, false, "", null, mode === "original" ? "" : mode);
  });
}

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
  const entry = { key: url, url, title: file.name.slice(0, 200) || "Mídia local", mode: "vod",
    local: true, file, fileKey, audio: file.type.startsWith("audio/") || audioPath.test(file.name) };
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
  pageKind = "explore";
  const changed = libraryView !== tab.dataset.library;
  if (changed) {
    ++loadTicket;
    activeImport?.abort();
  }
  if (changed) {
    filterMode = "all";
    tabs.forEach(tab => tab.setAttribute("aria-pressed",String(tab.dataset.mode === "all")));
  }
  showLibrary(tab.dataset.library);
  const list = changed && libraryView === "mine" ? playlists.get(playlistFilter.value) : null;
  if (list?.addon?.query) void importRemote(new URL(list.url), list.mode, list, list.addon.index);
  else void openSavedPlaylist(list);
}));
for (const field of refinements) field.addEventListener("change", () => renderList(true));
playlistFilter.addEventListener("change", () => {
  ++loadTicket;
  activeImport?.abort();
  resetRefinements();
  saveLibraryView();
  renderList(true);
  void openSavedPlaylist(playlists.get(playlistFilter.value));
});
clearFilters.addEventListener("click", () => {
  const queryChanged = Boolean(search.value);
  search.value = "";
  resetRefinements();
  themeToggle.setAttribute("aria-pressed","false");
  setMode("all");
  if (queryChanged) updateAddonSearch();
  search.focus();
});
themeToggle.addEventListener("click", () => {
  themeToggle.setAttribute("aria-pressed", String(themeToggle.getAttribute("aria-pressed") !== "true"));
  renderList(true);
});
let initialView;
try { initialView = JSON.parse(localStorage.getItem(LIBRARY_VIEW_KEY) ?? "null"); } catch {}
const initialList = playlists.has(initialView?.list) && !playlists.get(initialView.list).disabled ? initialView.list : [...playlists.values()].find(item=>!item.disabled)?.key;
updatePlaylistOptions(initialList);
let infoRequestId = 0;
function openInfo(entry, resumeItem) {
  const requestId = ++infoRequestId;
  const panel = get("info-dialog");
  const infoArt = get("info-art");
  setArtwork(infoArt, entry.background || entry.art);
  infoArt.dataset.fit = entry.background ? "cover" : "contain";
  panel.dataset.contentMode = entry.mode === "live" ? "live" : "vod";
  get("info-title").textContent = entry.title;
  get("info-meta").textContent = [entry.year,entry.genre || entry.genres?.join(" · "),entry.runtime].filter(Boolean).join("  ·  ");
  showRating(get("info-score"),entry.rating);
  get("info-note").textContent = entry.descriptionPt || entry.description || entry.note;
  const trailer = get("info-trailer");
  trailer.hidden = !/^[\w-]{11}$/.test(entry.trailerId || "");
  if (!trailer.hidden) trailer.href = "https://www.youtube.com/watch?v=" + entry.trailerId;
  else trailer.removeAttribute("href");
  const save = get("info-save");
  function refresh() {
    save.textContent = isSaved(entry) ? "✓ Na lista" : "+ Minha lista";
    save.setAttribute("aria-pressed", String(isSaved(entry)));
  }
  refresh();
  save.onclick = () => { toggleSaved(entry); refresh(); };
  const play = get("info-play");
  play.textContent = entry.addon?.type === "series" ? "Ver episódios" :
    entry.mode === "live" ? "Assistir ao vivo" : "Assistir";
  play.onclick = () => {
    panel.close();
    if (entry.addon) {
      // Reveal the player immediately; source lookup continues asynchronously.
      // Fullscreen is deliberately user-controlled through the player toolbar.
      void openAddonEntry(entry, true, resumeItem);
      return;
    }
    start(entry);
    if (!get("screen").hidden) get("screen").scrollIntoView({ block: "start" });
  };
  const row = get("info-row");
  const related = relatedAddonTitles(entry);
  get("info-related").hidden = !related.length;
  renderRelatedTitles(row, related, openInfo, () => play);

  // Catalog cards can contain only the provider's short listing data. Hydrate
  // the details dialog itself so synopsis, artwork, year, rating and suggestions
  // are available before the user presses Play. This also covers live channels.
  if (entry.addon) {
    const hydrate = entry.mode === "live"
      ? previewMetadata(entry, true).then(meta => ({ details: meta }))
      : loadEntryMetadata(entry, AbortSignal.timeout(9000));
    void hydrate.then(({ details, records = [] } = {}) => {
      if (!details || requestId !== infoRequestId || !panel.open) return;
      const fields = addonDetails(details, entry.addon.manifestUrl);
      for (const record of records) {
        if (!record || record === details) continue;
        const fallback = addonDetails(record, entry.addon.manifestUrl);
        for (const key of ["description", "descriptionPt", "art", "background", "scene", "runtime",
          "year", "rating", "trailerId"]) fields[key] ||= fallback[key];
        if (!fields.genres.length) fields.genres = fallback.genres;
      }
      for (const key of ["description", "descriptionPt", "art", "background", "scene", "runtime",
        "year", "rating", "trailerId", "genres"]) {
        if (fields[key] && (!Array.isArray(fields[key]) || fields[key].length) && !entry[key]) entry[key] = fields[key];
      }
      if (entry.descriptionPt || entry.description) get("info-note").textContent = entry.descriptionPt || entry.description;
      get("info-meta").textContent = [entry.year, entry.genre || entry.genres?.join(" · "), entry.runtime]
        .filter(Boolean).join("  ·  ");
      showRating(get("info-score"), entry.rating);
      if (entry.background || entry.art) {
        setArtwork(infoArt, entry.background || entry.art);
        infoArt.dataset.fit = entry.background ? "cover" : "contain";
      }
      trailer.hidden = !/^[\\w-]{11}$/.test(entry.trailerId || "");
      if (!trailer.hidden) trailer.href = "https://www.youtube.com/watch?v=" + entry.trailerId;
      else trailer.removeAttribute("href");
      const enriched = relatedAddonTitles(entry);
      get("info-related").hidden = !enriched.length;
      renderRelatedTitles(row, enriched, openInfo, () => play);
    }).catch(() => {});
  }
  panel.onkeydown = event => {
    if (event.target.closest(".featured-actions, #info-close")) enterRelatedTitles(event, row);
  };
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
  get("info-close").focus({preventScroll:true});
}
// Arrow navigation stays scoped to the library. Player shortcuts and dialog focus remain native.
document.addEventListener("keydown",event => {
  if (!document.body.classList.contains("big-screen") || event.defaultPrevented ||
      event.altKey || event.ctrlKey || event.metaKey || document.querySelector("dialog[open],:popover-open")) return;
  const target = event.target;
  if (!target.matches(".catalog-entry, .player-header button, .featured-actions button, .featured-actions a")) return;
  if (!["ArrowRight","ArrowLeft","ArrowUp","ArrowDown"].includes(event.key)) return;
  const horizontal = ["ArrowRight","ArrowLeft"].includes(event.key);
  const step = ["ArrowRight","ArrowDown"].includes(event.key) ? 1 : -1;
  const groups = [...document.querySelectorAll(".player-header, #featured .featured-actions, .shelf-track, .shelf-grid")].map(group =>
    [...group.querySelectorAll(".catalog-entry,button:not(.card-favorite,[data-remove]),a")].filter(item => item.getClientRects().length && !item.disabled)
  ).filter(group => group.length);
  const row = groups.findIndex(group => group.includes(target));
  if (row < 0) return;
  const column = groups[row].indexOf(target);
  const grid = target.closest(".shelf-grid");
  const stride = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 0;
  const nextRow = groups[row+step];
  const next = horizontal ? groups[row][column+step] :
    (stride && groups[row][column+stride*step]) || nextRow?.[Math.min(column,nextRow.length-1)];
  if (next) {
    event.preventDefault();
    next.focus({preventScroll:true});
    next.scrollIntoView({block:"nearest",inline:"nearest"});
  }
});
get("info-close").onclick = () => get("info-dialog").close();
get("feature-details").onclick = () => openInfo(featured);
get("feature-save").onclick = () => toggleSaved(featured);
document.addEventListener("brisa-saved-change",() => {
  paintHeroSave();
  if (pageKind === "saved" || pageKind === "home") renderList();
});
for (const link of document.querySelectorAll("[data-page-link]")) link.onclick = () => navigateLibrary(link.dataset.pageLink);
get("brand-home").onclick = () => navigateLibrary("home");
get("home-genres").onclick = () => {
  navigateLibrary("explore");
  revealFilters(true);
  get("toggle-filters").focus();
};
get("home-live").onclick = () => { navigateLibrary("explore"); setMode("live"); };
get("home-lists").onclick = () => {
  navigateLibrary("explore");
  document.querySelector('[data-library="mine"]').click();
};
get("nav-search").onclick = () => {
  if (libraryView === "catalog") navigateLibrary("explore");
  search.focus();
};
get("nav-tv").onclick = () => {
  if (session && !castVideo.hidden && !castVideo.disabled) { castVideo.click(); return; }
  const enabled = document.body.classList.toggle("big-screen");
  get("nav-tv").setAttribute("aria-pressed",String(enabled));
  get("nav-tv").title = enabled ? "Sair do modo TV" : "Modo TV · Transmitir durante a reprodução";
};
get("nav-media").onclick = () => {
  get("media-menu").hidePopover();
  get("source-picker").open = true;
  address.focus();
};
get("media-menu").addEventListener("click",event => {
  if (event.target.closest("button")) get("media-menu").hidePopover();
});


showLibrary("catalog");
get("feature-live").addEventListener("click", () => {
  if (pageKind === "home") navigateLibrary("explore");
  setMode("live");
  document.querySelector('[data-mode="live"]').focus();
});
get("feature-play").addEventListener("click", () => {
  if (!featured) return;
  if (featured.addon) {
    void openAddonEntry(featured, true);
    return;
  }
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
const nativeFullscreen = globalThis.webkit?.messageHandlers?.brisaFullscreen;
playerBox.classList.toggle("wrapper-fullscreen-only", !desktopFullscreen);
new ResizeObserver(() => {
  picture.style.setProperty("--video-actions-height", `${playbackActions.offsetHeight}px`);
}).observe(playbackActions);

 function documentFullscreenElement() {
  return document.fullscreenElement ?? document.webkitFullscreenElement;
}

function fullscreenElement() {
  if (playerBox.classList.contains("native-fullscreen")) return playerBox;
  return documentFullscreenElement();
}

globalThis.brisaSetPlayerFullscreen = function (enabled) {
  playerBox.classList.toggle("native-fullscreen", enabled === true && !get("screen").hidden);
  refreshFullscreen();
};
async function toggleFullscreen() {
  // The details-to-player transition reveals the player before media loading
  // creates a playback session. Allow fullscreen during that short interval.
  if (!session && get("screen").hidden) return;
  if (nativeFullscreen) {
    nativeFullscreen.postMessage(!fullscreenElement());
    return;
  } else if (desktopFullscreen) {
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
      else {
        status("A tela cheia não está disponível nesta janela.", true);
        return;
      }
      if (fullscreenElement()) await lockMobileLandscape();
    }
  } catch {
    status("Não foi possível alternar para tela cheia.", true);
  }
}
async function lockMobileLandscape() {
  if (!window.matchMedia("(max-width: 900px) and (pointer: coarse)").matches) return false;
  const orientation = window.screen?.orientation;
  if (typeof orientation?.lock !== "function") return false;
  try {
    await orientation.lock("landscape");
    return true;
  } catch {
    return false;
  }
}
function unlockFullscreenOrientation() {
  try { window.screen?.orientation?.unlock?.(); } catch {}
}
function refreshFullscreen() {
  const full = !!fullscreenElement();
  if (!full) {
    picture.removeAttribute("data-controls-visible");
    unlockFullscreenOrientation();
  }
  const controls = get("episode-controls");
  if (full) episodeMenu.append(controls);
  else addonPanel.prepend(controls);
  refreshEpisodeButtons();
  const label = full ? "Sair da tela cheia" : "Tela cheia";
  fullscreenButton.setAttribute("aria-label", label);
  fullscreenButton.title = label;
  fullscreenButton.setAttribute("aria-pressed", String(full));
  if (!full && !stopButton.hidden) showPlaybackControls({ schedule: !video.paused && !video.ended });
}

function seekRange() {
  const seekable = video.seekable;
  const current = video.currentTime;
  if (session?.seekable === false) {
    const buffered = video.buffered;
    for (let index = 0; index < seekable.length; index++) {
      const start = seekable.start(index);
      const end = seekable.end(index);
      if (current < start || current > end) continue;
      for (let buffer = 0; buffer < buffered.length; buffer++) {
        const from = Math.max(start, buffered.start(buffer));
        const to = Math.min(end, buffered.end(buffer));
        if (from < to && current >= from && current <= to) return [from, to];
      }
    }
    return null;
  }
  if (seekable.length) {
    for (let index = 0; index < seekable.length; index++) {
      if (current >= seekable.start(index) && current <= seekable.end(index)) {
        return [seekable.start(index), seekable.end(index)];
      }
    }
    const last = seekable.length - 1;
    return [seekable.start(last), seekable.end(last)];
  }
  return video.readyState && Number.isFinite(video.duration) ? [0, video.duration] : null;
}

function refreshSeek() {
  const remote=tvRequest?.playing && tvRequest.duration>0;
  const current=remote ? tvRequest.seconds : video.currentTime;
  const range = remote ? [0,tvRequest.duration] : seekRange();
  const shared = !get("shared-controls").hidden;
  const live = session?.entry.mode === "live";
  skipBack.disabled = !range || shared && live || current <= range[0] + .15;
  skipForward.disabled = !range || shared && live || current >= range[1] - .15;
  timeline.hidden = !range || live;
  seekPosition.disabled = shared || (remote && !tvRequest.receiver);
  if (range && !live) {
    seekPosition.min = String(range[0]);
    seekPosition.max = String(range[1]);
    seekPosition.value = String(current);
    get("current-time").textContent = formatTime(current);
    get("total-time").textContent = formatTime(range[1]);
  }
}
function skipBy(delta) {
  if (tvRequest?.playing) return void controlTv(tvRequest,delta<0?"back":"forward");
  if (!get("shared-controls").hidden) {
    const control = get(delta < 0 ? "room-back" : "room-forward");
    if (session?.entry.mode !== "live") control.click();
    return;
  }
  const range = seekRange();
  if (range) video.currentTime = Math.max(range[0], Math.min(range[1], video.currentTime + delta));
}
function seekFromTimeline() {
  if (seekPosition.disabled || timeline.hidden) return;
  const position = Number(seekPosition.value);
  if (tvRequest?.receiver && tvRequest.playing) {
    remoteCommand(tvRequest,"seek",position);
    return;
  }
  if (session?.seekable === false) {
    const range = seekRange();
    if (range) video.currentTime = Math.max(range[0], Math.min(range[1], position));
    return;
  }
  video.currentTime = position;
}
function togglePlayback() {
  if (tvRequest?.playing) return void controlTv(tvRequest,tvRequest.paused?"resume":"pause");
  if (!session || session.failed || session.retry) return;
  if (!get("shared-controls").hidden) {
    get(video.paused ? "room-play" : "room-pause").click();
  } else if (video.paused) beginPlayback(session);
  else video.pause();
}

function refreshCastButton() {
  const connected = Boolean(tvRequest?.playing);
  castVideo.hidden = !connected && (!transportBridge() || !session || session.failed || session.isolated && !session.mp4Ready);
  castVideo.setAttribute("aria-pressed", String(connected));
  iconLabel(castVideo, connected ? "Controlar reprodução na TV" : "Transmitir vídeo");
}

const tvDialog = get("tv-dialog");
const tvMessage = get("tv-message");
const tvDevices = get("tv-devices");
const tvConvertButton = get("tv-convert");
let remoteTvConversion = null;

async function convertRemoteForTv() {
  if (!session || !transportBridge() || remoteTvConversion?.running) return;
  const entry = session.entry;
  const source = makeSource(entry.url);
  if (entry.mode !== "vod" || entry.local || entry.hls || entry.dash ||
      !source || source.protocol !== "https:") return;
  const id = crypto.getRandomValues(new Uint32Array(1))[0];
  const token = tvSecret();
  const controller = new AbortController();
  const job = remoteTvConversion = { id, token, controller, running: true, ready: false };
  tvConvertButton.disabled = true;
  tvConvertButton.textContent = "Preparando vídeo…";
  tvMessage.textContent = "Baixando a fonte com conexão segura. O arquivo será convertido para H.264/AAC; mantenha o Brisa aberto.";
  transportBridge().postMessage({ brisaTransport: "convertremote", id, token, url: source.href, transcode: true });
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(2 * 60 * 60 * 1000)]);
  try {
    while (remoteTvConversion === job && !signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const response = await fetch("/player-convert?id=" + id, {
        signal, cache: "no-store", credentials: "omit", redirect: "error"
      });
      if (!response.ok) throw Error("worker");
      const result = await response.json();
      if (remoteTvConversion !== job) return;
      if (result === null) continue;
      if (Number.isFinite(result.download) && Number.isFinite(result.total) && result.total > 0) {
        const percent = Math.min(100, Math.floor(result.download / result.total * 100));
        tvMessage.textContent = "Baixando fonte para conversão… " + percent + "%";
        continue;
      }
      if (result.running) {
        tvMessage.textContent = "Convertendo para H.264/AAC e preparando o arquivo para a TV…";
        continue;
      }
      if (typeof result.address === "string") {
        const route = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/([0-9a-f]{48})\.mp4$/u.exec(result.address);
        if (!route || Number(route[1]) > 65535 || route[2] !== token) throw Error("route");
        job.running = false;
        job.ready = true;
        tvConvertButton.disabled = false;
        tvConvertButton.textContent = "Vídeo preparado — procurar TVs";
        tvMessage.textContent = "Conversão concluída. Agora procure sua TV.";
        startTvSearch();
        return;
      }
      const errors = {
        busy: "Outra conversão já está em andamento.",
        missing: "FFmpeg não foi encontrado no PATH.",
        unsupported: "Esta fonte exige autenticação especial ou não é um arquivo HTTPS progressivo compatível.",
        invalid: "A fonte não entregou um arquivo de vídeo válido ou não aceita leitura por intervalos.",
        network: "Não foi possível baixar a fonte. Verifique a conexão ou tente outra fonte.",
        timeout: "O download ou a conversão excedeu o tempo permitido.",
        transcode: "O FFmpeg não conseguiu converter este vídeo. Verifique se há suporte a libx264 e AAC.",
        limit: "O arquivo excede o limite permitido para conversão.",
        disk: "Não foi possível preparar o arquivo no disco.",
        relay: "Não foi possível disponibilizar o vídeo convertido para a TV."
      };
      throw Error(errors[result.error] || "Não foi possível converter esta fonte.");
    }
  } catch (error) {
    if (remoteTvConversion === job && !controller.signal.aborted) {
      tvMessage.textContent = error.message || "Falha ao preparar a fonte para a TV.";
      tvConvertButton.disabled = false;
      tvConvertButton.textContent = "Tentar converter novamente";
      job.running = false;
    }
  }
}

tvConvertButton.addEventListener("click", () => {
  if (remoteTvConversion?.ready) startTvSearch();
  else void convertRemoteForTv();
});

// The TV clock is authoritative. Never echo play/pause events caused by corrections.
const tvOptions = get("tv-options");
const tvMirror = get("tv-mirror");
function configureTv(request) {
  const partyActive = !get("shared-controls").hidden;
  const vod = session.entry.mode === "vod";
  tvOptions.hidden = !vod;
  tvMirror.checked = partyActive && vod;
  request.mirror = tvMirror.checked;
}
// The renderer or room clock is authoritative. Never send corrective seeks upstream.
function resetPlaybackSync(owner) {
  if (owner) owner.correction = null;
  if (video.playbackRate !== 1) video.playbackRate = 1;
}

function alignPlayback(owner, target, paused, changed, coarse = false) {
  const now = performance.now();
  if (changed) resetPlaybackSync(owner);
  const state = owner.correction ??= { nextSeek: 0, direction: 0 };
  const range = seekRange();
  const blocked = video.seeking || video.readyState < 1 || !Number.isFinite(target) || !range ||
    (!paused && !changed && video.readyState < 3);
  if (!blocked) target = Math.max(range[0], Math.min(range[1], target));
  const drift = target - video.currentTime;
  const gap = Math.abs(drift);
  const direction = Math.sign(drift);
  let rate = 1;
  if (!blocked && now >= state.nextSeek) {
    const threshold = paused ? (coarse ? .55 : .08) : changed ? (coarse ? .6 : .22) : (coarse ? 1.25 : .85);
    if (gap > threshold && (changed || paused || gap > 2 || state.direction === direction)) {
      state.nextSeek = now + 1400;
      video.currentTime = target;
    } else if (!paused && !video.paused && video.readyState >= 3 && direction === state.direction &&
               gap > (coarse ? .21 : .08) * (video.playbackRate === 1 ? 1.6 : 1)) {
      rate += direction * Math.min(.055, gap * .15);
    }
  }
  state.direction = blocked || paused ? 0 : direction;
  if (video.playbackRate !== rate) video.playbackRate = rate;
}

// Estimate a whole-second clock's tick between consecutive DLNA observations.
// A renderer may keep reporting PLAYING while its media clock is frozen.
function tvClock(request, position) {
  const now = performance.now();
  const sample = now - (position.delayMs || 0);
  const seconds = position.seconds;
  const prev = request.clock;
  const changed = !prev || prev.paused !== position.paused || sample - prev.sample > 2000 ||
    seconds < prev.seconds || seconds - prev.seconds > 1 + (sample - prev.sample) / 1000;
  const advanced = changed || seconds !== prev.seconds;
  const lastAdvance = advanced ? sample : prev.lastAdvance;
  const stalled = !position.paused && sample - lastAdvance > 2100;
  const coarse = !request.receiver && Number.isInteger(seconds) && (changed || prev.coarse);
  let tick = sample - 500;
  if (coarse && !changed && !prev.stalled) {
    tick = advanced ? (prev.sample + sample) / 2 : prev.tick;
  }
  request.clock = { seconds, sample, lastAdvance, tick, coarse, paused: position.paused, stalled };
  const elapsed = coarse ? Math.min(1, (sample - tick) / 1000) : 0;
  // A paused integer report represents the entire second. Keep an in-range frame.
  const held = coarse && Math.floor(video.currentTime) === seconds ? video.currentTime - seconds : 0;
  const target = seconds + (position.paused || stalled ? held : elapsed + (now - sample) / 1000);
  return { target, coarse, stalled, changed: changed || prev.stalled !== stalled };
}

function followTv(request, position) {
  if (!request.mirror || request.state !== session || request.pendingTrack || !video.readyState) return;
  if (position.ended || position.stopped || position.error || (!position.moving && !position.paused)) {
    resetPlaybackSync(request);
    request.clock = null;
    video.pause();
    return;
  }
  if (!Number.isFinite(position.seconds)) {
    resetPlaybackSync(request);
    if (position.paused) video.pause();
    return;
  }
  const clock = tvClock(request, position);
  const paused = position.paused || clock.stalled || (request.receiver && request.stalled);
  alignPlayback(request, clock.target, paused, clock.changed, clock.coarse);
  if (paused) video.pause();
  else if (video.paused && position.moving && !request.playBlocked) {
    request.playBlocked = true;
    video.play().then(() => { request.playBlocked = false; }).catch(error => {
      if (error.name === "AbortError") { request.playBlocked = false; return; }
      if (request === tvRequest) status("Use os controles da TV no Brisa para reativar a imagem no PC.",true);
    });
  }
}
function setMirror(request, enabled) {
  request.mirror = enabled;
  request.playBlocked = false;
  request.clock = null;
  resetPlaybackSync(request);
  if (!enabled) video.pause();
  else followTv(request, {seconds:request.seconds, paused:request.paused, moving:!request.paused});
}
function finishRemote(request,message,failed = false) {
  if (request !== tvRequest) return;
  if (request.playing && !request.mirror) video.pause();
  cancelTvSearch();
  tvDevices.replaceChildren();
  tvMessage.textContent = message;
  refreshPlaybackButtons();
  status(message,failed);
}
function remoteState(request) {
  const context = tvSeries(request);
  // Window long series around the current episode to bound UTF-8 message size.
  const first = Math.max(0,(context?.index || 0)-35);
  const episodes = context ? context.episodes.slice(first,first+80).map(({season,number,name},i)=>({
    index:first+i,season,number,name:String(name || "").slice(0,60),
    watched:watched.has("series:" + JSON.stringify([request.state.entry.mediaInfo.addon.id,context.episodes[first+i].id]))
  })) : [];
  const info = request.state.entry.mediaInfo;
  const artwork = storedArt(info?.episodeContext?.episode?.thumbnail) || storedArt(info?.background) || storedArt(request.state.entry.art);
  return {title:request.state.entry.title.slice(0,200),episodes,current:context?.index,artwork,
    canNext:!!context?.advance,autoplay:autoplayNextSetting.checked,
    busy:!!(request.pendingTrack || request.resolving),countdown:request.countdown,
    seconds:request.seconds,duration:request.duration,paused:request.paused,
    offset:request.offset,command:request.command};
}
function remoteCommand(request,action,seconds) {
  request.command={id:++request.serial,action,seconds};
  request.commandUntil=performance.now()+2200;
  if (action==="pause" || action==="resume") {
    request.paused=action==="pause";
    if(request.paused && request.mirror) video.pause();
    refreshPlaybackButtons();
  }
  if(action==="stop") {
    request.stopping=performance.now()+1700;
    tvMessage.textContent="Encerrando a sessão na TV…";
  }
  return true;
}
function pairInstructions(result) {
  tvOptions.hidden = true;
  tvDevices.replaceChildren();
  tvMessage.textContent = "Na TV selecionada, abra o navegador de internet e digite este endereço.";
  const box=document.createElement("div");
  box.className="tv-pairing";
  for(const [label,value] of [["Endereço na TV",result.address],["PIN da sessão",result.pin]]) {
    const text=document.createElement("small"),code=document.createElement("strong");
    text.textContent=label;
    code.textContent=value;
    box.append(text,code);
  }
  const note=document.createElement("small");
  note.textContent="Use uma rede privada de confiança. A conexão local usa HTTP. Mantenha esta janela aberta até parear. O código expira em 3 minutos.";
  tvDevices.append(box,note);
}
async function runReceiver(request,initial) {
  request.serial=0;
  request.duration=video.duration;
  request.seconds=request.offset;
  request.track=request.lastTrack=0;
  request.tracks=new Map([[0,session.entry]]);
  const deadline=performance.now()+180000;
  pairInstructions(initial);
  while (request===tvRequest && request.state===session) {
    if(request.stopping && performance.now()>=request.stopping) {
      tvDialog.close();
      return finishRemote(request,"Transmissão encerrada.");
    }
    if(!request.playing && performance.now()>deadline)
      return finishRemote(request,"Pareamento expirado. Feche e escolha a TV novamente.",true);
    if(request.playing && performance.now()-request.lastReport>25000 && !request.pendingTrack)
      return finishRemote(request,"A TV deixou de responder. Verifique a rede e abra uma nova sessão.",true);
    if(request.busy){await new Promise(resolve=>setTimeout(resolve,150));continue}
    const message={brisaTransport:"tvremote",id:request.id,state:remoteState(request)};
    let reply;
    try {
      request.busy=exchangeTv(request,message);
      reply=await request.busy;
    } finally {request.busy=null}
    if(request!==tvRequest)return;
    if(!reply || typeof reply!=="object")throw Error("TV disconnected");
    if(reply.paired && !request.playing){
      request.playing=true;
      request.lastReport=performance.now();
      cancelNextEpisode(session);
      if (!request.mirror) video.pause();
      tvDevices.replaceChildren();
      tvDialog.close();
      refreshPlaybackButtons();
      status("Brisa Play TV conectado. Se necessário, pressione OK na TV.");
    }
    if(request.playing){
      if(Number.isInteger(reply.failedTrack) && request.pendingTrack===reply.failedTrack){
        request.tracks.delete(reply.failedTrack);
        tvEpisodeFailed(request,tvSeries(request));
      }
      if(Number.isInteger(reply.track) && reply.track!==request.track){
        request.offset=0;
        request.command=undefined;
        request.lastReport=performance.now();
        request.lastAdvance=0;
        request.playBlocked=false;
        adoptTvTrack(request,reply.track,reply.sourceIndex);
      }
      const p=reply.progress;
      if(p){
        const now=performance.now();
        request.lastReport=now;
        if(p.error)return finishRemote(request,"Formato incompatível com o navegador da TV. Tente outra fonte MP4 ou o modo DLNA.",true);
        if (request.command && p.ack === request.command.id) request.command=undefined;
        if (request.command && now >= request.commandUntil) request.command=undefined;
        p.moving=!p.paused && !p.ended && p.seconds!==request.seconds;
        if(p.moving || p.paused || !request.lastAdvance)request.lastAdvance=now;
        request.stalled=now-request.lastAdvance>2500;
        if (!request.command || p.ack == null) updateTvTime(request,p);
      }
      const action=reply.action,context=tvSeries(request);
      if(action==="stop")return finishRemote(request,"Sessão encerrada pela TV.");
      if(action==="cancel" && context)context.cancelled=true;
      if(action==="next" && context)void changeTvEpisode(request,context.index+1);
      if(action?.startsWith("episode:") && context)void changeTvEpisode(request,Number(action.slice(8)));
      if(["pause","resume","back","forward"].includes(action))remoteCommand(request,action);
    }
    await new Promise(resolve=>setTimeout(resolve,request.command?55:request.playing && !request.paused?230:450));
  }
}


function cancelTvSearch() {
  tvOptions.hidden=true;
  if (tvRequest?.receiver) tvDevices.replaceChildren();
  if (tvRequest?.mirror) resetPlaybackSync(tvRequest);
  tvRequest?.wakeMonitor?.();
  if (tvRequest?.playing && tvRequest.state === session && session.tvPosition != null) {
    rememberPosition(session,true);
    if (Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration,session.tvPosition);
    delete session.tvPosition;
    delete session.tvDuration;
    delete session.tvEnded;
  }
  tvRequest?.controller?.abort();
  if (tvRequest) transportBridge()?.postMessage({ brisaTransport: "cancelcast", id: tvRequest.id });
  tvRequest = null;
  refreshSeek();
  refreshCastButton();
}
tvDialog.addEventListener("close", () => {
  if (!tvRequest || tvDialog.open || tvRequest.playing) return;
  if (!tvRequest.readyUntil || tvRequest.sending) cancelTvSearch();
});
get("tv-close").addEventListener("click", () => tvDialog.close());

// Ask only for bytes of the active video. The TV supplies neither URLs nor headers.
async function readTvBytes(request, job) {
  const {begin, end} = job;
  const url = makeSource(request.state.entry.url);
  if (!url || !Number.isSafeInteger(begin) || !Number.isSafeInteger(end) ||
      begin < 0 || end < begin || end - begin >= 524288) throw Error();
  const signal = request.controller.signal;
  const options = {credentials:"omit", referrerPolicy:"no-referrer",signal};
  request.readFailure = "O player também não conseguiu ler o vídeo.";
  // Reuse a full-file response when the server ignores Range. Keep at most one
  // unfinished network chunk, and never present an arbitrary offset as a match.
  let stream = request.sequential;
  if (stream && stream.next !== begin) {
    if (begin !== 0) throw Error();
    void stream.reader.cancel().catch(()=>{});
    request.sequential = stream = null;
  }
  let reader = stream?.reader;
  let keep = false;
  try {
    let total = request.mediaSize;
    let size = end - begin + 1;
    if (!stream) {
      const response = await fetch(url.href, {...options,headers:{Range:`bytes=${begin}-${end}`}});
      reader = response.body?.getReader();
      if (!reader || !makeSource(response.url) || ![200,206].includes(response.status)) throw Error();
      const header = response.headers.get("content-range");
      const length = Number(response.headers.get("content-length"));
      request.readFailure = "O player não conseguiu confirmar o tamanho do vídeo.";
      if (response.status === 200) {
        if (begin !== 0) throw Error();
        total = length;
        stream = {reader,next:0};
      } else if (header !== null) {
        const range = /^bytes\s+(\d+)-(\d+)\s*\/\s*(\d+)$/i.exec(header.trim());
        if (!range || Number(range[1]) !== begin || Number(range[2]) > end || Number(range[2]) >= Number(range[3])) throw Error();
        total = Number(range[3]);
        size = Number(range[2])-begin+1;
      } else {
        // A 206 Content-Length describes the chunk, not the file.
        if (!total) {
          const head = await fetch(url.href, {...options,method:"HEAD"});
          if (head.status !== 200 || !makeSource(head.url) || head.url !== response.url) throw Error();
          total = Number(head.headers.get("content-length"));
        }
        if (length > 0) size = Math.min(size,length);
      }
    }
    if (!Number.isSafeInteger(total) || total <= begin || (request.mediaSize && total !== request.mediaSize)) throw Error();
    request.mediaSize = total;
    request.readFailure = "O trecho recebido pelo player não corresponde ao vídeo solicitado.";
    size = Math.min(size,total-begin);
    if (size <= 0) throw Error();
    const buf = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const {value,done} = stream?.tail ? {value:stream.tail} : await reader.read();
      if (done || !value.length || (!stream && value.length > size-offset)) throw Error();
      const count = Math.min(value.length,size-offset);
      buf.set(value.subarray(0,count),offset);
      if (stream) stream.tail = count < value.length ? value.subarray(count) : null;
      offset += count;
    }
    if (stream && begin+size < total) {
      stream.next = begin+size;
      request.sequential = stream;
      keep = true;
    }
    request.readFailure = "O player recebeu os dados, mas não conseguiu preparar o formato para a TV.";
    return {tvBytes:mediaBase64(buf),total};
  } finally {
    if (!keep) {
      request.sequential = null;
      void reader?.cancel().catch(()=>{});
    }
  }
}

async function serveTvReads(request) {
  const signal = request.controller.signal;
  let usingBrowser = false;
  while (!signal.aborted && tvRequest === request) {
    try {
      const job = await (await fetch("/player-tv-read?id="+request.id,{cache:"no-store",signal})).json();
      if (job) {
        usingBrowser = true;
        const timeout = setTimeout(()=>request.controller.abort(),12000);
        const reply = await readTvBytes(request,job).catch(()=>({tvBytes:"",total:0}));
        clearTimeout(timeout);
        if (!signal.aborted) transportBridge().postMessage({...reply,id:request.id,ticket:job.ticket});
        continue;
      }
      if (request.playing && !usingBrowser) return;
    } catch { if (signal.aborted) return; }
    await new Promise(resolve=>setTimeout(resolve,usingBrowser ? 35 : 200));
  }
}

function tvSeries(request) {
  return get("shared-controls").hidden && request.state.entry.mediaInfo?.episodeContext;
}

function tvCountdown(request, position) {
  const context = tvSeries(request);
  if (!context?.advance || context.cancelled || !autoplayNextSetting.checked || position.error) return null;
  const {seconds,duration} = request;
  if (incompleteAddonVideo(request.state.entry, duration)) return null;
  if (!(duration > 0) || !Number.isFinite(seconds)) return null;
  const credits = request.state.entry.markers?.credits ?? context.episode.credits;
  const marked = credits > 0 && credits < duration;
  if (position.ended || (position.stopped && duration - seconds <= 3 && !request.wasPaused)) return 0;
  if (position.stopped || (position.moving === false && !position.paused)) return null;
  const delay = NEXT_EPISODE_DELAY / 1000;
  const start = marked ? credits : duration - delay;
  if (seconds < start) return null;
  // Only media time counts. Pausing or buffering must never finish the countdown.
  return Math.max(marked ? 0 : 1, Math.ceil(Math.min(duration, start + delay) - seconds));
}

async function changeTvEpisode(request, index) {
  const context = tvSeries(request);
  if (!context || !context.episodes[index] || request !== tvRequest || request.switching || request.advancing) return;
  if (request.pendingTrack || request.resolving) return;
  if (request.queued && index===context.index+1 && !request.finished) {
    request.advancing=true;
    const track=request.track;
    await controlTv(request,"next");
    // Some renderers report success before the URI changes. Do not send Next twice.
    for (let i=0;i<16 && tvRequest===request && request.track===track;i++)
      await new Promise(resolve=>setTimeout(resolve,300));
    request.advancing=false;
    if (request!==tvRequest || request.track!==track) return;
  }
  request.resolving = true;
  tvMessage.textContent = "Preparando episódio na TV…";
  status(tvMessage.textContent);
  try {
    if (await sendTvEpisode(request, context, index, true)) return;
  } catch {
    // The existing relay stays active even if the add-on is unavailable.
  } finally {
    request.resolving = false;
  }
  tvEpisodeFailed(request,context);
}

function tvEpisodePicker(request, context) {
  const seasons = document.createElement("select"), items = document.createElement("select");
  seasons.setAttribute("aria-label","Temporada na TV");
  items.setAttribute("aria-label","Episódio na TV");
  const groups = new Map();
  context.episodes.forEach(({season,number,name}, index) => {
    const key = String(season);
    if (!groups.has(key)) {
      groups.set(key,[]);
      seasons.append(option(key,season ? "Temporada "+season : "Especiais"));
    }
    groups.get(key).push(option(String(index),"Episódio "+(number ?? index+1)+(name ? " · "+name : "")));
  });
  const sync = () => items.replaceChildren(...groups.get(seasons.value));
  seasons.value = String(context.episode.season);
  seasons.onchange = sync;
  sync();
  items.value = String(context.index);
  const apply = makeButton("Assistir na TV");
  apply.onclick = () => changeTvEpisode(request,Number(items.value));
  tvDevices.append(seasons,items,apply);
}

function shouldQueue(request) {
  const context = tvSeries(request);
  return !!context?.advance && !context.cancelled && autoplayNextSetting.checked &&
    !request.state.entry.hls && !request.switching;
}

function tvEpisodeFailed(request,context) {
  if (request !== tvRequest || context !== tvSeries(request)) return;
  request.pendingTrack = null;
  request.advancing = false;
  request.autoFailed = true;
  tvMessage.textContent = "Não foi possível iniciar esse episódio. A TV continua selecionada. Tente novamente.";
  status(tvMessage.textContent, true);
}

function prepareTvNext(request) {
  const context = tvSeries(request);
  return sendTvEpisode(request, context, context.index + 1, false);
}

async function sendTvEpisode(request, context, index, immediate) {
  const next = context.describe(index);
  const episode = next.episodeContext.episode;
  const {streams} = await resolveEpisodeSources(next, episode.id, episode.streams, request.controller.signal);
  if (request !== tvRequest || context !== tvSeries(request) ||
      (!immediate && (!shouldQueue(request) || request.resolving || request.pendingTrack))) return false;
  const candidates = addonSources(streams,next)
    .filter(({media,rank}) => media && rank !== null && !media.hls && !media.dash &&
      !media.transport && media.url.startsWith("https://"))
    .sort((a,b) => b.rank - a.rank).slice(0,6).map(choice => choice.media);
  if (!candidates.length) return false;
  const track = ++request.lastTrack;
  const [url,...urls] = candidates.map(media => media.httpVideo?.url ?? media.url);
  request.tracks.set(track, candidates);
  if (immediate) request.pendingTrack = track;
  const reply = await controlTv(request,"queue",{track,token:tvSecret(),url,urls,immediate,
    allowHttp:candidates.some(media => media.httpVideo)});
  if (reply === "ok") return true;
  request.tracks.delete(track);
  return false;
}

function adoptTvTrack(request,track,sourceIndex = 0) {
  const sources=request.tracks.get(track);
  const entry=Array.isArray(sources) ? sources[sourceIndex] : sources;
  if (!entry || request.switching) return;
  request.pendingTrack=null;
  request.autoFailed=false;
  request.advancing=false;
  request.queued=false;
  for (const id of request.tracks.keys()) if (id < track - 1) request.tracks.delete(id);
  const wasOpen=tvDialog.open;
  // Rebind the paused desktop player while keeping the TV's native relay alive.
  tvRequest=null;
  start(entry,0,0,request.mirror);
  tvRequest=request;
  request.track=track;
  request.transitionAt=performance.now();
  request.clock=null;
  if (request.mirror) resetPlaybackSync(request);
  request.resumeSent=false;
  request.stopCount=0;
  request.shortcut=null;
  request.hasPlayed=false;
  request.state=session;
  request.duration=0;
  request.seconds=0;
  request.prepared=false;
  request.finished=false;
  request.notice=null;
  const context=entry.mediaInfo.episodeContext;
  context.syncSelect(context.index);
  addonChoices.replaceChildren();
  refreshCastButton();
  if (wasOpen) showTvControls(request);
}

// DLNA reports playback states, not physical keys. Count distinct pauses
// separated by confirmed playback. A seek alone never changes the episode.
function tvRemoteStep(request, position, now) {
  const context = tvSeries(request);
  if (!context || position.stopped || request.pendingTrack || request.resolving ||
      request.advancing || request.transitionAt != null || request.localPause ||
      now < request.ignoreSeekUntil || !request.hasPlayed) {
    request.shortcut = null;
    return 0;
  }
  if (!position.paused && !position.moving) return 0;
  let gesture = request.shortcut;
  if (gesture && now - gesture.last > 4500) gesture = request.shortcut = null;
  if (position.moving) {
    if (gesture) gesture.resumed = true;
    return 0;
  }
  if (!gesture) {
    if (!request.paused) request.shortcut = {count:1, last:now, resumed:false};
    return 0;
  }
  if (gesture.resumed) {
    gesture.count++;
    gesture.last = now;
    gesture.resumed = false;
  }
  if (gesture.count < 2 || (gesture.count === 2 && now - gesture.last < 3000)) return 0;
  request.shortcut = null;
  const step = gesture.count === 2 ? 1 : -1;
  return context.episodes[context.index+step] ? step : 0;
}

function updateTvTime(request, position) {
  if (request.mirror && (position?.transient || !position || position.error)) resetPlaybackSync(request);
  if (position?.transient) return;
  if (!position || position.error) {
    if (position?.error) tvMessage.textContent = "A TV não conseguiu reproduzir essa fonte. Tente outra fonte.";
    return;
  }
  if (Number.isInteger(position.failedTrack)) {
    request.tracks?.delete(position.failedTrack);
    if (request.pendingTrack === position.failedTrack) tvEpisodeFailed(request,tvSeries(request));
  }
  if (Number.isInteger(position.track) && position.track!==request.track && request.tracks)
    adoptTvTrack(request,position.track,position.sourceIndex);
  const step=request.receiver ? 0 : tvRemoteStep(request,position,performance.now());
  if (step) {
    request.paused = true;
    void changeTvEpisode(request,tvSeries(request).index+step);
    return;
  }
  if (position.moving) {
    request.localPause=false;
    request.hasPlayed=true;
  }
  request.queued=position.queued;
  if (!position.stopped) request.wasPaused = Boolean(position.paused);
  request.paused = position.paused;
  if (position.duration > 0) request.duration = position.duration;
  if (!position.stopped && Number.isFinite(position.seconds)) request.seconds = position.seconds;
  // Samsung can publish the new URI before its duration and playback state.
  if (request.transitionAt!=null) {
    if (position.moving && request.seconds>0 || position.paused) request.transitionAt=null;
    else if (performance.now()-request.transitionAt<12000) {
      if (position.stopped && !request.resumeSent && performance.now()-request.transitionAt>2000) {
        request.resumeSent=true;
        void controlTv(request,"resume");
      }
      return;
    } else request.transitionAt=null;
  }
  request.stopCount=position.stopped ? (request.stopCount || 0)+1 : 0;
  if (position.stopped && request.stopCount<3) return;
  request.finished = !!(position.ended || position.stopped);
  followTv(request,position);
  refreshPlaybackButtons();
  request.state.tvPosition = request.seconds;
  request.state.tvDuration = request.duration;
  request.state.tvEnded = Boolean(position.ended);
  rememberPosition(request.state, request.finished || request.lastSavedPause !== request.paused);
  request.lastSavedPause = request.paused;
  const countdown = tvCountdown(request,position);
  request.countdown = countdown;
  refreshSeek();
  if (request.toggle) request.toggle.textContent = request.paused ? "Retomar" : "Pausar";
  if (request.notice) {
    request.notice.hidden = countdown === null;
    request.notice.textContent = "Continuar assistindo · cancelar próximo ("+countdown+" s)";
  }
  if (countdown !== null) {
    status("Próximo episódio em "+countdown+" s. Abra os controles da TV para cancelar.");
    if (!countdown && !request.autoFailed && !request.pendingTrack && !request.resolving && (!request.paused || request.finished))
      void changeTvEpisode(request,tvSeries(request).index+1);
  }
}

function cancelFailedMonitor(request) {
  if (tvRequest!==request) return;
  cancelTvSearch();
  refreshCastButton();
  status("O Brisa perdeu a conexão com a TV.",true);
}

function waitForTv(request, delay) {
  if (request !== tvRequest) return;
  return new Promise(resolve => {
    request.wakeMonitor = () => {
      clearTimeout(timer);
      request.wakeMonitor = null;
      resolve();
    };
    const timer = setTimeout(request.wakeMonitor, delay);
  });
}

async function monitorTv(request) {
  while (tvRequest === request) {
    if (request.switching) { await waitForTv(request,250); continue; }
    if (request.tracks && request.transitionAt==null && !request.finished && !request.busy) {
      if (!request.prepared && !request.pendingTrack && !request.resolving && shouldQueue(request)) {
        request.prepared=true;
        void prepareTvNext(request).catch(()=>{ /* The ordinary end-of-video path remains available. */ });
      } else if (request.prepared && !shouldQueue(request)) {
        request.prepared=false;
        await controlTv(request,"unqueue");
      }
    }
    if (!request.busy) {
      const started = performance.now();
      const reply = await controlTv(request,"position");
      if (request === tvRequest && !reply && request.mirror) resetPlaybackSync(request);
      if (request === tvRequest && reply && typeof reply === "object") {
        reply.delayMs = Math.min(500, (performance.now() - started) / 2);
        updateTvTime(request,reply);
      }
    }
    await waitForTv(request, request.finished && !request.pendingTrack ? 1500 :
      request.shortcut ? 120 : request.mirror ? 220 : tvSeries(request) ? 300 : 900);
  }
}

async function exchangeTv(request,message) {
  transportBridge().postMessage(message);
  for (let i=0;i<100 && tvRequest===request;i++) {
    await new Promise(resolve=>setTimeout(resolve,i===0 && request.receiver?35:150));
    if (tvRequest!==request) return;
    const reply=await (await fetch("/player-tv?id="+request.id,{cache:"no-store"})).json();
    if (reply!==null) return reply;
  }
  return false;
}
async function controlTv(request,action,queue) {
  if (tvRequest !== request) return false;
  if (request.receiver && !queue) return remoteCommand(request,action);
  if (request.busy) {
    if (action === "position") return;
    await request.busy.catch(()=>{});
    return controlTv(request,action,queue);
  }
  try {
    if (queue && !queue.immediate && !shouldQueue(request)) return false;
    if (["pause","resume","forward","back"].includes(action)) {
      request.shortcut=null;
      request.ignoreSeekUntil=performance.now()+2000;
    }
    request.busy = exchangeTv(request,queue ? {brisaTransport:"tvqueue",id:request.id,...queue} :
      {brisaTransport:"tvcontrol",id:request.id,action});
    const reply = await request.busy;
    if (tvRequest !== request) return false;
    if (reply === false) {
      request.missedReplies = (request.missedReplies || 0) + 1;
      if (request.missedReplies < 3) return false;
    } else request.missedReplies = 0;
    if (reply==="changed" || reply===false || action==="stop" && reply==="ok") {
      tvDialog.close();
      cancelTvSearch();
      refreshCastButton();
      status(reply==="ok" ? "Transmissão encerrada." : "Envio encerrado no computador. Confira a TV.");
      return reply==="ok";
    }
    if (action==="position" || queue || action==="unqueue") return reply;
    if (reply==="ok") {
      if (action==="pause" || action==="resume") request.localPause=request.paused=action==="pause";
      if (request.mirror) {
        request.clock = null;
        resetPlaybackSync(request);
        if (action === "pause") video.pause();
        request.wakeMonitor?.();
      }
      if (request.toggle) request.toggle.textContent=request.paused?"Retomar":"Pausar";
      return true;
    }
  } catch {} finally { request.busy=null; }
  if (tvRequest===request) {
    const message="A TV não confirmou o comando. Tente usar o controle remoto.";
    tvMessage.textContent=message;
    status(message,true);
  }
  return false;
}

function showTvControls(request) {
  tvOptions.hidden=true;
  tvMessage.textContent = (request.receiver ? "Brisa Play TV · " : "DLNA · ") + request.name;
  tvDevices.replaceChildren();
  const add=(label,fn)=>{const button=makeButton(label);button.addEventListener("click",fn);tvDevices.append(button);return button;};
  request.toggle=add(request.paused?"Retomar":"Pausar",()=>controlTv(request,request.paused?"resume":"pause"));
  if (session.entry.mode==="vod") {
    add(request.mirror && !request.playBlocked ? "Somente TV" : "Assistir no PC e na TV",()=>{
      setMirror(request,!request.mirror || request.playBlocked);
      showTvControls(request);
    });
    add("Voltar 10 s",()=>controlTv(request,"back"));
    add("Avançar 10 s",()=>controlTv(request,"forward"));
    const context=tvSeries(request);
    if (context) {
      const hint=document.createElement("small");
      hint.textContent="No controle da TV, com o vídeo rodando, pressione Play/Pausa 3 vezes para o próximo episódio ou 5 para o anterior. Aguarde 1 segundo entre toques e deixe pausado por 3 segundos. As setas movem apenas o vídeo.";
      if(!request.receiver)tvDevices.append(hint);
      tvEpisodePicker(request,context);
      if (context.index>0) add("Episódio anterior",()=>changeTvEpisode(request,context.index-1));
      if (context.advance) {
        add("Próximo episódio",()=>changeTvEpisode(request,context.index+1));
        request.notice=add("Cancelar próximo",()=>{context.cancelled=true;request.notice.hidden=true;});
        request.notice.hidden=true;
      }
    }
  }
  add("Encerrar transmissão",()=>controlTv(request,"stop"));
  if (!tvDialog.open) tvDialog.showModal();
}

async function pollTv(request, sending = false) {
  const active = () => tvDialog.open && tvRequest === request && session === request.state;
  const deadline = performance.now() + (sending ? 50000 : 30000);
  try {
    while (active() && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 350));
      if (!active()) return;
      const result = await (await fetch("/player-tv?id=" + request.id, {cache:"no-store"})).json();
      if (!active()) return;
      if (result === null) continue;
      if (result === "playing" && sending) {
        request.seconds=request.offset;
        request.duration=video.duration;
        cancelNextEpisode(session);
        request.playing = true;
        request.track=request.lastTrack=0;
        request.tracks=new Map([[0,session.entry]]);
        if (!request.mirror) video.pause();
        void monitorTv(request).catch(()=>cancelFailedMonitor(request));
        tvDialog.close();
        refreshCastButton();
        status("Reproduzindo na TV. Abra o botão de transmissão para controlar o vídeo.");
        return;
      }
      if (sending && Number.isInteger(result?.stage)) {
        tvMessage.textContent = [
          "A TV não alcançou o Brisa. Confira a permissão de rede privada do aplicativo no Windows.",
          "A TV não solicitou o vídeo no formato esperado.",
          "O computador não conseguiu acessar a fonte para transmissão.",
          "A fonte não oferece vídeo direto compatível. Tente outra fonte.",
          "A TV recebeu os dados do arquivo, mas não iniciou o vídeo.",
          "A TV recebeu o vídeo, mas não confirmou a reprodução. Verifique o formato.",
          "O Windows não informou o endereço da TV ou a seleção expirou. Abra o seletor novamente.",
          "A TV não iniciou esta transmissão HLS. Tente uma fonte MP4.",
          "O Brisa não conseguiu preparar o vídeo no computador. Tente outra fonte ou recarregue o episódio.",
          "O provedor recusou o acesso ao vídeo. Reabra o episódio para obter um novo link.",
          "A fonte não retornou um arquivo de vídeo compatível com a TV. Selecione outra fonte.",
          "O servidor retornou uma posição ou um tamanho de vídeo inválido. Tente outra fonte.",
          "O destino da mídia não passou na verificação de rede. Escolha uma fonte HTTPS pública.",
          "O servidor não aceitou o pedido do vídeo para a TV. Atualize a fonte do episódio.",
          "O endereço do servidor de vídeo não é público. A transmissão foi bloqueada.",
          "A fonte retornou um redirecionamento inválido ou repetido."
        ][result.stage] || "Não foi possível transmitir por DLNA. Tente outra fonte de vídeo.";
        request.controller?.abort();
        if (request.readFailure && result.stage >= 8) tvMessage.textContent += " " + request.readFailure;
        if (Number.isInteger(result.http)) tvMessage.textContent += ` (HTTP ${result.http})`;
        return;
      }
      if (!Array.isArray(result) || sending) break;
      if (result.length) {
        request.readyUntil = performance.now() + 70000;
        setTimeout(() => {
          if (tvRequest !== request || request.sending) return;
          cancelTvSearch();
          tvDevices.replaceChildren();
          tvMessage.textContent = "A busca expirou. Feche e abra o seletor para atualizar as TVs.";
        }, 70000);
      }
      tvMessage.textContent = result.length ? "Selecione a TV para enviar o vídeo." : "Nenhuma TV DLNA encontrada. Ligue a TV e confira a rede local.";
      if(result.length) configureTv(request);
      result.forEach((device, index) => {
        const name = typeof device === "string" ? device : device.name;
        const button = makeButton(name.slice(0, 100) || "TV " + (index + 1));
        button.addEventListener("click", () => {
          if (!active()) return;
          request.offset=session.entry.mode==="vod" ? video.currentTime : 0;
          request.mirror=!tvOptions.hidden && tvMirror.checked;
          tvOptions.hidden=true;
          request.sending = true;
          request.key = device.key;
          request.name = button.textContent;
          if (!session.entry.hls && !session.isolated) void serveTvReads(request);
          tvDevices.replaceChildren();
          tvMessage.textContent = "Aguardando a TV. Se ela pedir permissão, confirme no controle remoto.";
          const entry = session.entry;
          const token = tvSecret();
          transportBridge().postMessage({brisaTransport:"cast", token, id:request.id, index, url:entry.url,
            seconds:entry.mode === "vod" ? Math.floor(video.currentTime) : 0, hls:Boolean(entry.hls), live:entry.mode==="live"});
          void pollTv(request, true);
        });
        tvDevices.append(button);
      });
      if (request.preferredDevice) {
        const matches = result.filter(device => device.key === request.preferredDevice);
        if (matches.length === 1) tvDevices.children[result.indexOf(matches[0])].click();
      }
      return;
    }
  } catch {}
  if (active()) request.controller?.abort();
  if (active()) tvMessage.textContent = sending
    ? "A TV não confirmou a reprodução. Tente outra fonte de vídeo."
    : "Não foi possível consultar as TVs DLNA. Confira a rede local e tente novamente.";
}

castVideo.addEventListener("click", () => {
  if (!session || castVideo.hidden || castVideo.disabled) return;
  if (tvRequest?.playing) {
    showTvControls(tvRequest);
    return;
  }
  if (tvRequest?.state === session && !tvRequest.sending && tvRequest.readyUntil > performance.now()) {
    tvDialog.showModal();
    return;
  }
  startTvSearch();
});
function tvSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2,"0")).join("");
}
function startTvSearch(target) {
  if (session?.isolated && !session.mp4Ready) {
    status("Aguarde o vídeo iniciar antes de transmitir.", true);
    return;
  }
  const preferredDevice=target?.key ?? target;
  cancelTvSearch();
  tvDevices.replaceChildren();
  if (!tvDialog.open) tvDialog.showModal();
  const url = makeSource(session.entry.url);
  const canConvert = session.entry.mode === "vod" && !session.entry.local &&
    !session.entry.hls && !session.entry.dash && url?.protocol === "https:";
  tvConvertButton.hidden = !canConvert;
  tvConvertButton.disabled = Boolean(remoteTvConversion?.running);
  tvConvertButton.textContent = remoteTvConversion?.ready
    ? "Vídeo preparado — procurar TVs" : "Converter para formato compatível com a TV";
  if (!url || url.protocol !== "https:" || session.entry.local || session.entry.dash) {
    tvMessage.textContent = canConvert
      ? "Esta fonte pode ser preparada para a TV." 
      : "Esta fonte não tem um link HTTPS progressivo compatível com a TV. HLS e DASH ainda precisam de um adaptador específico.";
    if (!canConvert) return;
    if (!remoteTvConversion?.ready) return;
  }
  tvMessage.textContent = "Procurando TVs DLNA na rede local. Os resultados aparecem conforme forem encontrados…";
  tvRequest = {id:crypto.getRandomValues(new Uint32Array(1))[0], state:session, preferredDevice, controller:new AbortController()};
  transportBridge().postMessage({brisaTransport:"discover", id:tvRequest.id});
  void pollTv(tvRequest);
}
function refreshPlaybackButtons() {
  const paused = tvRequest?.playing ? tvRequest.paused : video.paused || video.ended;
  iconLabel(mediaPlay, paused ? "Reproduzir" : "Pausar", paused ? "play" : "pause");
  mediaPlay.disabled = !session || Boolean(session.failed || session.converting);
  const muted = video.muted || video.volume === 0;
  iconLabel(mediaMute, muted ? "Ativar som" : "Silenciar", muted ? "mute" : "volume");
  mediaMute.setAttribute("aria-pressed", String(muted));
  mediaVolume.value = String(video.muted ? 0 : video.volume);
  get("pip").hidden = !document.pictureInPictureEnabled || !video.videoWidth;
  refreshEpisodeButtons();
  refreshCastButton();
}

mediaPlay.addEventListener("click", togglePlayback);
video.addEventListener("click", () => {
  if (window.matchMedia("(pointer: coarse)").matches) return;
  togglePlayback();
});
mediaMute.addEventListener("click", () => {
  if (video.volume === 0) video.volume = 1;
  else video.muted = !video.muted;
});
mediaVolume.addEventListener("input", () => {
  video.volume = Number(mediaVolume.value);
  video.muted = false;
});
seekPosition.addEventListener("input", seekFromTimeline);
get("pip").addEventListener("click", async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch { status("Imagem sobre imagem indisponível neste aparelho.", true); }
});
for (const name of ["emptied", "play", "pause", "ended", "error", "volumechange", "loadedmetadata", "resize"]) {
  video.addEventListener(name, refreshPlaybackButtons);
}
video.addEventListener("play", () => showPlaybackControls());
video.addEventListener("playing", () => showPlaybackControls());
video.addEventListener("pause", () => showPlaybackControls({ schedule: false }));
video.addEventListener("ended", () => showPlaybackControls({ schedule: false }));

skipBack.addEventListener("click", () => skipBy(-10));
skipForward.addEventListener("click", () => skipBy(10));
fullscreenButton.addEventListener("click", toggleFullscreen);
let controlsHideTimer;
const controlsHideDelay = 3200;

function hasKeyboardPlaybackFocus() {
  return !!playbackActions.querySelector(":focus-visible") || stopButton.matches(":focus-visible");
}

function showPlaybackControls({ schedule = true } = {}) {
  window.clearTimeout(controlsHideTimer);
  picture.setAttribute("data-controls-visible", "");
  if (!schedule || video.paused || video.ended || document.hidden ||
      hasKeyboardPlaybackFocus() ||
      playbackActions.querySelector("details[open]")) return;
  controlsHideTimer = window.setTimeout(() => {
    if (video.paused || video.ended || hasKeyboardPlaybackFocus() ||
        playbackActions.querySelector("details[open]")) return;
    picture.removeAttribute("data-controls-visible");
  }, controlsHideDelay);
}

function keepPlaybackControlsVisible() {
  showPlaybackControls({ schedule: !video.paused && !video.ended });
}

picture.addEventListener("pointermove", event => {
  if (event.pointerType === "touch") return;
  showPlaybackControls();
});
picture.addEventListener("pointerdown", event => {
  if (event.pointerType !== "touch") keepPlaybackControlsVisible();
});
picture.addEventListener("pointerup", event => {
  if (event.pointerType !== "touch" ||
      event.target.closest(".playback-actions, .player-close-button")) return;
  window.clearTimeout(controlsHideTimer);
  if (picture.hasAttribute("data-controls-visible")) picture.removeAttribute("data-controls-visible");
  else showPlaybackControls();
});
picture.addEventListener("click", event => {
  if (!window.matchMedia("(pointer: coarse)").matches || event.detail === 0) return;
  if (event.target.closest(".playback-actions, .player-close-button")) return;
  window.clearTimeout(controlsHideTimer);
  if (picture.hasAttribute("data-controls-visible")) picture.removeAttribute("data-controls-visible");
  else showPlaybackControls();
});
picture.addEventListener("pointerleave", event => {
  if (event.pointerType === "touch") return;
  if (!video.paused && !hasKeyboardPlaybackFocus() &&
      !playbackActions.querySelector("details[open]")) {
    window.clearTimeout(controlsHideTimer);
    controlsHideTimer = window.setTimeout(() => picture.removeAttribute("data-controls-visible"), 500);
  }
});
playbackActions.addEventListener("pointerdown", keepPlaybackControlsVisible);
playbackActions.addEventListener("input", keepPlaybackControlsVisible);
playbackActions.addEventListener("change", keepPlaybackControlsVisible);
playbackActions.addEventListener("focusin", () => showPlaybackControls({ schedule: true }));
playbackActions.addEventListener("focusout", () => {
  window.setTimeout(() => {
    if (!hasKeyboardPlaybackFocus()) showPlaybackControls();
  }, 0);
});
playbackActions.addEventListener("toggle", keepPlaybackControlsVisible, true);
picture.addEventListener("keydown", () => showPlaybackControls());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) window.clearTimeout(controlsHideTimer);
  else if (!video.paused) showPlaybackControls();
});
document.addEventListener("fullscreenchange", refreshFullscreen);
document.addEventListener("webkitfullscreenchange", refreshFullscreen);
for (const name of ["emptied", "loadedmetadata", "durationchange", "timeupdate", "progress"]) {
  video.addEventListener(name, refreshSeek);
}
refreshSeek();
document.addEventListener("keydown", event => {
  if (listDialog.open || tvDialog.open || get("addon-hub").open) return;
  if (event.key === "Escape" && episodeMenu.open) {
    episodeMenu.open = false;
    episodeMenu.querySelector("summary").focus();
    event.preventDefault();
    return;
  }
  if (event.key === "Escape" && fullscreenElement() && !get("party-dialog").open) {
    event.preventDefault();
    if (nativeFullscreen) nativeFullscreen.postMessage(false);
    else if (desktopFullscreen) desktopFullscreen.postMessage(false);
    else if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else document.webkitExitFullscreen?.();
    return;
  }
  if (!session || event.altKey || event.ctrlKey || event.metaKey || get("party-dialog").open
      || event.target.closest("input,textarea,select,button,summary,[contenteditable]")) return;
  if (!playerBox.contains(event.target) && !fullscreenElement()) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey && key === "n" && !nextEpisode.hidden) {
    event.preventDefault();
    if (!event.repeat) advanceEpisode();
  } else if (["ArrowLeft", "ArrowRight"].includes(event.key) || key === "j" || key === "l") {
    event.preventDefault();
    skipBy(event.key === "ArrowLeft" || key === "j" ? -10 : 10);
  } else if (event.code === "Space" || event.key.toLowerCase() === "k") {
    event.preventDefault();
    togglePlayback();
  } else if (event.key.toLowerCase() === "m") {
    event.preventDefault();
    mediaMute.click();
  } else if (event.key.toLowerCase() === "f") {
    event.preventDefault();
    void toggleFullscreen();
  }
});
async function searchCatalogPages(list, query) {
  const ticket = ++loadTicket;
  activeImport?.abort();
  const request = new AbortController();
  activeImport = request;
  const term = searchKey(query);
  const current = () => ticket === loadTicket && libraryView === "mine" && addonQuery() === query
    && playlists.get(playlistFilter.value) === list;
  const matches = () => [...sources.values()].some(item =>
    !item.catalogOnly && item.playlists?.has(list.key) && searchKey(item.title).includes(term));
  try {
    for (let page = 0; current() && list.addon.next && page < 12; page++) {
      if (matches()) return;
      feedback("Buscando nas próximas páginas do catálogo…");
      const result = await loadAddonCatalog(new URL(list.url), request.signal, list, list.addon.index, list.addon.next, "");
      if (!current()) return;
      if (!result.entries.length) {
        list.addon.next = null;
        feedback("");
        break;
      }
      list = result.list;
      importEntries(result.entries, list, true);
    }
    if (current() && !matches() && list.addon.next) {
      list.addon.manualSearch = query;
      renderList();
      feedback("");
    }
  } catch {
    if (current()) {
      failedEditorPage = true;
      feedback("Não foi possível consultar a próxima página da lista.", true);
    }
  } finally {
    if (activeImport === request) {
      activeImport = null;
      if (current()) {
        list.addon.manualSearch = query;
        scheduleFeed();
      }
    }
  }
}

let federatedSearchController = null;
let federatedSearchTicket = 0;

async function searchInstalledAddonCatalogs(query) {
  federatedSearchController?.abort();
  const controller = federatedSearchController = new AbortController();
  const ticket = ++federatedSearchTicket;
  const term = searchKey(query);
  const installed = [...playlists.values()].filter(list => activeAddon(list) && list.addon?.catalogs?.length);
  const tasks = [];
  for (const list of installed) {
    const catalogs = list.addon.catalogs;
    for (let index = 0; index < catalogs.length; index++) {
      const category = catalogs[index];
      if (!category.searchable) continue;
      if (pageKind === "movie" && category.type !== "movie") continue;
      if (pageKind === "series" && !isSeriesType(category.type)) continue;
      if (pageKind === "novels" && !(/novela|soap/i.test([category.type, category.title, category.id].join(" "))
          || isSeriesType(category.type))) continue;
      tasks.push({ list, index });
    }
  }
  if (!tasks.length) {
    feedback("Nenhum catálogo instalado declara pesquisa remota para este tipo de conteúdo.");
    return;
  }
  feedback("Pesquisando nos catálogos dos complementos instalados…");
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length && !controller.signal.aborted) {
      const task = tasks[cursor++];
      try {
        const result = await loadAddonCatalog(new URL(task.list.url), controller.signal, task.list, task.index, 0, query);
        if (result.entries.length) results.push({ source: task.list, entries: result.entries });
      } catch (error) {
        if (controller.signal.aborted) return;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, tasks.length) }, () => worker()));
  if (controller.signal.aborted || ticket !== federatedSearchTicket || searchKey(addonQuery()) !== term) return;
  const merged = new Map();
  for (const result of results) {
    for (const entry of result.entries) {
      if (!merged.has(entry.key)) merged.set(entry.key, entry);
    }
  }
  for (const [source, entries] of results.map(result => [result.source, result.entries])) {
    if (!playlists.has(source.key)) continue;
    const stableList = { ...source, addon: { ...source.addon, query: "" } };
    importEntries(entries, stableList, true);
  }
  renderList(false, true);
  feedback(merged.size
    ? `${merged.size.toLocaleString("pt-BR")} resultado(s) encontrados nos catálogos pesquisáveis.`
    : "Nenhum resultado nos catálogos pesquisáveis. Alguns complementos não oferecem pesquisa remota.");
}

function updateAddonSearch() {
  clearTimeout(addonSearchTimer);
  const query = addonQuery();
  if (libraryView === "catalog") {
    federatedSearchController?.abort();
    if (query.length < 2) { feedback(""); return; }
    addonSearchTimer = setTimeout(() => void searchInstalledAddonCatalogs(query), 450);
    return;
  }
  const list = libraryView === "mine" ? playlists.get(playlistFilter.value) : null;
  const addon = list?.addon;
  if (!addon) return;
  const current = addon.catalogs[addon.index];
  if (!current) return;
  if (!current.searchable && addon.next && query.length >= 3) {
    addonSearchTimer = setTimeout(() => void searchCatalogPages(list, query), 400);
    return;
  }
  let index = current.searchable ? addon.index : addon.catalogs.findIndex(item =>
    item.searchable && item.type === current.type);
  if (index < 0) index = addon.catalogs.findIndex(item => item.searchable && isSeriesType(item.type));
  if (index < 0 || (!current.searchable && !query)) return;
  ++loadTicket;
  activeImport?.abort();
  if (query === addon.query) { feedback(""); return; }
  addonSearchTimer = setTimeout(() => {
    if (libraryView === "mine" && playlists.get(playlistFilter.value) === list) {
      void importRemote(new URL(list.url), list.mode, list, index, 0, query);
    }
  }, 350);
}
search.addEventListener("input", () => {
  renderList(true);
  updateAddonSearch();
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
quality.addEventListener("change", () => {
  if (session?.hls) session.hls.currentLevel = Number(quality.value);
  if (session?.dash) {
    session.dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: !quality.value } } } });
    if (quality.value) session.dash.setRepresentationForTypeById("video", quality.value);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) rememberPosition(session, true);
});
window.addEventListener("pagehide", () => rememberPosition(session, true));


// Keep management independent of the current selection and video playback.
function addonInfo(raw) {
  return {version:addonText(raw?.version,32), description:addonText(raw?.description,180),
    logo:makeSource(raw?.logo)?.href, configurable:raw?.configurable===true || raw?.behaviorHints?.configurable===true};
}
function sourceError(error) {
  if(error?.name==="TimeoutError")return "Tempo esgotado. Tente novamente em alguns minutos.";
  if(error instanceof TypeError)return "Falha de rede ou acesso bloqueado. Verifique o domínio, a conexão e se a fonte permite acesso pelo navegador sem redirecionar.";
  const http=/HTTP (\d{3})/.exec(error?.message)?.[1];
  if(http)return "HTTP "+http+" · "+({401:"Autenticação necessária.",403:"Acesso recusado.",404:"Endereço não encontrado.",429:"Limite de consultas atingido."}[http] || "O servidor não respondeu como esperado.");
  return error?.message || "A fonte não pôde ser lida.";
}
const addonHub = (() => {
  const dialog=get("addon-hub"),content=get("hub-content"),form=get("hub-form");
  const input=get("hub-url"),type=get("hub-type"),note=get("hub-status");
  let tab="installed",check=null,operation=0;

  function message(text="",error=false){
    note.textContent=text;
    note.dataset.error=String(error);
  }
  function button(label,fn){
    const item=makeButton(label);
    item.addEventListener("click",fn);
    return item;
  }
  function element(tag,text,cls){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    node.textContent=text;
    return node;
  }
  function card(title,subtitle,badge,logo,off=false,currentSource){
    const item=element("article","","hub-item"),head=element("div","");
    const mark=element("span",title.slice(0,1).toUpperCase(),"hub-mark");
    head.append(mark,element("strong",title));
    if(logo && makeSource(logo)?.origin===makeSource(currentSource)?.origin){
      const image=document.createElement("img");
      image.alt="";image.referrerPolicy="no-referrer";image.loading="lazy";
      image.onerror=()=>image.replaceWith(mark);
      mark.replaceWith(image);image.src=logo;
    }
    const label=element("b",badge);label.dataset.off=String(off);head.append(label);
    item.append(head,element("small",subtitle));
    const actions=element("div","","hub-actions");item.append(actions);content.append(item);
    return actions;
  }
  function inspect(url,mode) {
    if(!url || (mode==="all")!==isAddonManifest(url)) {
      message(mode==="all"?"Informe um endereço HTTPS ou stremio:// que termine em manifest.json.":"Informe o endereço HTTPS de uma lista.",true);
      return false;
    }
    return true;
  }
  function typed(){return makeSource(input.value.trim().replace(/^stremio:\/\//iu,"https://"))}
  // A probe never opens a stream or sends the manifest address to another service.
  const health=new Map(), probes=new Map();
  const maxAge=5*60*1000;
  function paintHealth(list){
    const el=probes.get(list.key);
    if(!el)return;
    const value=health.get(list.key);
    const fresh=value && Date.now()-value.at<maxAge;
    const state=list.disabled?"off":fresh?value.state:"unknown";
    el.dataset.health=state;
    const resource=list.mode==="all"?"Manifesto":"Lista";
    const label={up:resource+" acessível",down:resource+" indisponível",pending:"Verificando…",unknown:"Não verificado",off:"Desativado"}[state];
    const timed=state==="up"||state==="down";
    const time=timed?new Date(value.at).toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"";
    el.textContent=label+(timed?" · "+time:"");
    if(timed)el.title=value.detail;
    else el.removeAttribute("title");
    const detail=el.nextElementSibling;
    if(detail?.classList.contains("health-detail")){
      const last=list.mode==="all" && !list.disabled && videoResults.get(list);
      const playback=last ? "Último vídeo ("+new Date(last.at).toLocaleTimeString("pt-BR")+") · "+last.detail : "";
      detail.textContent=[timed?value.detail:"",playback].filter(Boolean).join(" ");
      detail.hidden=!detail.textContent;
    }
  }
  function recordHealth(list,state,detail=""){
    if(!list)return;
    health.set(list.key,{state,detail,at:Date.now()});
    paintHealth(list);
  }
  function healthIndicator(list,actions){
    const el=element("span","","health-label");
    el.setAttribute("role","status");
    const detail=element("small","","health-detail");
    actions.before(el,detail);probes.set(list.key,el);paintHealth(list);
  }
  let batch=null;
  function cancelBatch(){
    batch?.abort();batch=null;
    for(const [key,value] of health)if(value.state==="pending")health.delete(key);
    for(const list of playlists.values())paintHealth(list);
  }
  async function checkSources(force=false){
    check?.abort();check=null;cancelBatch();
    const task=new AbortController();batch=task;
    const lists=[...playlists.values()].filter(list=>!list.disabled && list.mode==="all" && list.url && (force||!health.has(list.key)||Date.now()-health.get(list.key).at>=maxAge));
    if(!lists.length){
      batch=null;
      if(force)message("Nenhum complemento ativo para verificar.");
      return;
    }
    const queue=lists.slice();
    async function worker(){
      while(queue.length && !task.signal.aborted){
        const list=queue.shift();
        await diagnose(makeSource(list.url),list.mode,list,task);
      }
    }
    await Promise.all([worker(),worker(),worker()]);
    if(batch!==task)return;
    batch=null;
    if(force){
      const count=lists.filter(item=>health.get(item.key)?.state==="up").length;
      message(count+" de "+lists.length+" manifestos acessíveis neste PC.",count===0);
    }
  }

  async function diagnose(url,mode,list,group=null){
    if(!inspect(url,mode))return;
    if(!group){cancelBatch();check?.abort()}
    const task=group||new AbortController();if(!group)check=task;
    recordHealth(list,"pending");
    if(!group)message("Consultando "+url.hostname+"…");
    let result;
    try{
      if(mode==="all"){
        const manifest=await loadAddonJson(url,eitherSignal(task.signal,AbortSignal.timeout(10000)));
        const catalogs=addonCatalogs(manifest).length,streams=addonResourceSpecs(manifest,"stream").length;
        if(!addonText(manifest?.name)||(!streams&&!catalogs&&!manifest?.behaviorHints?.configurationRequired))
          throw Error("O servidor respondeu, mas o manifesto não oferece catálogos ou fontes compatíveis.");
        result="Manifesto acessível · "+catalogs+" catálogo(s) · "+streams+" recurso(s) de reprodução. O teste não abre vídeos.";
      }else{
        const {text,base}=await loadPlaylist(url,task.signal);
        const entries=parsePlaylist(text,base,mode);
        if(!entries.length)throw Error("Lista sem entradas compatíveis.");
        result="Lista acessível · "+entries.length+" entrada(s).";
      }
      if(task.signal.aborted || (group?batch:check)!==task)return;

      recordHealth(list,"up",result);
      if(!group)message(result);
    }catch(error){
      if(task.signal.aborted || (group?batch:check)!==task)return;
      result=sourceError(error);

      recordHealth(list,"down",result);
      if(!group)message(result,true);
    }
    if(!group&&list&&tab==="diagnostics")render();
    if(!group&&list&&dialog.open)void checkSources();
  }
  function mask(){
    input.type="password";get("hub-reveal").textContent="Mostrar URL";
  }
  function choose(view){
    cancelBatch();
    check?.abort();check=null;operation++;
    tab=view;message();mask();input.value="";
    type.value=view==="iptv"?"live":"all";
    for(const node of dialog.querySelectorAll("[data-hub]"))node.setAttribute("aria-pressed",String(node.dataset.hub===view));
    form.hidden=view!=="add";render();dialog.scrollTop=0;
    if(!form.hidden)input.focus();
    if(tab==="installed"||tab==="diagnostics")void checkSources();
  }
  async function install(url,mode,existing){
    if(!inspect(url,mode))return;
    const duplicate=[...playlists.values()].find(item=>item.url===url.href);
    if(duplicate&&!existing){
      message("Esta fonte já está instalada como “"+duplicate.title+"”. Use Atualizar ou Ativar na lista.",true);
      return;
    }
    check?.abort();check=null;
    const id=++operation;
    message("Carregando "+url.hostname+"…");
    const promise=importRemote(url,mode,existing);
    const ticket=loadTicket;
    await promise;
    if(id!==operation||!dialog.open)return;
    if(ticket!==loadTicket){message("Consulta substituída por outra operação.",true);return}
    const text=inputStatus.textContent,failed=inputStatus.dataset.error==="true";
    const list=playlists.get(mode+" "+url.href);
    if(!failed && list){
      recordHealth(list,"up",mode==="all"?"Manifesto carregado no Brisa.":"Lista carregada no Brisa.");
      choose(mode==="all"?"installed":"iptv");
      message((existing?"Atualizado · ":"Instalado · ")+list.title+" · "+text);
    }else {if(existing)void checkSources(true);message(text||"Não foi possível instalar a fonte.",true);}
  }
  function toggle(list){
    if(playlists.get(list.key)!==list)return;
    ++loadTicket;activeImport?.abort();operation++;
    cancelBatch();check?.abort();health.delete(list.key);
    list.disabled=!list.disabled;
    if(!savePlaylists()){list.disabled=!list.disabled;message("Não foi possível salvar a alteração.",true);return}
    if(list.disabled){
      removePlaylistEntries(list.key);
      list.loaded=false;
      libraryPages.delete(list);
      failedPages.delete(list);
      delete list.addon;
      if(selectedAddonEntry?.addon?.manifestUrl?.href===list.url)clearAddonSelection();
    }
    updatePlaylistOptions();saveLibraryView();renderList(true);render();
    void checkSources();
    message(list.disabled?"Fonte desativada. As preferências foram mantidas.":"Fonte ativada. Selecione Abrir para carregar.");
  }
  function open(list){
    dialog.close();updatePlaylistOptions(list.key);showLibrary("mine");setMode(list.mode);
    playlistFilter.dispatchEvent(new Event("change"));
  }
  function render(){
    probes.clear();content.replaceChildren();
    if(tab==="add")return;
    const lists=[...playlists.values()].filter(item=>tab==="diagnostics"?!item.local:(item.mode==="all")===(tab==="installed"));
    if((tab==="installed"||tab==="diagnostics")&&lists.some(list=>list.mode==="all")){
      const bar=element("div","","health-bar");
      bar.append(element("small","O teste verifica o manifesto neste PC. Catálogos e vídeos podem ter disponibilidade diferente."),button("Verificar todos",()=>{check?.abort();message("Verificando complementos…");void checkSources(true)}));
      content.append(bar);
    }
    if(tab==="iptv")content.append(button("Importar arquivo de lista",()=>{dialog.close();playlistFile.click()}),button("Adicionar por URL",()=>{choose("add");type.value="live"}));
    if(!lists.length){
      const actions=card(tab==="diagnostics"?"Nenhuma URL cadastrada":"Nenhuma fonte nesta seção","Adicione uma URL para começar.","Brisa Play");
      actions.append(button("Adicionar",()=>{const iptv=tab==="iptv";choose("add");if(iptv)type.value="live"}));
    }
    for(const list of lists){
      const url=makeSource(list.url),info=list.info||{};
      const subtitle=[url?.hostname||"Arquivo local",info.version&&"v"+info.version,info.description].filter(Boolean).join(" · ");
      const actions=card(list.title,subtitle,list.disabled?"Desativado":list.configurationRequired?"Configurar":"Ativo",list.disabled?null:info.logo,list.disabled,list.url);
      if(url)healthIndicator(list,actions);
      if(tab==="diagnostics"){
        if(list.disabled)continue;
        actions.append(button("Testar conexão",()=>diagnose(url,list.mode,list)));continue;
      }
      if(!list.disabled)actions.append(button("Abrir",()=>open(list)));
      if(url){
        actions.append(button("Ver ou copiar URL",()=>inspectList(false,list)));
        if(!list.disabled)actions.append(button("Testar",()=>diagnose(url,list.mode,list)));
        if(!list.disabled)actions.append(button("Atualizar",()=>install(url,list.mode,list)));
        if(list.mode==="all"){
          const setup=addonSetupUrl(list);
          if(setup&&(list.configurationRequired||info.configurable)){
            const link=element("a","Configurar ↗");link.href=setup.href;link.target="_blank";link.rel="noopener noreferrer";actions.append(link);
          }
          actions.append(button(list.disabled?"Ativar":"Desativar",()=>toggle(list)));
        }
      }
      const remove=button("Remover",()=>inspectList(true,list));remove.className="hub-danger";actions.append(remove);
    }
  }
  get("empty-add").onclick=()=>{dialog.showModal();choose(playlists.size?"installed":"add")};
  get("open-hub").onclick=()=>{dialog.showModal();choose("installed")};
  get("hub-close").onclick=()=>dialog.close();
  dialog.addEventListener("close",()=>{cancelBatch();operation++;check?.abort();check=null;input.value="";mask();content.replaceChildren()});
  for(const node of dialog.querySelectorAll("[data-hub]"))node.onclick=()=>choose(node.dataset.hub);
  get("hub-test").onclick=()=>diagnose(typed(),type.value);
  get("hub-reveal").onclick=()=>{
    if(input.type==="text")return mask();
    input.type="text";get("hub-reveal").textContent="Ocultar URL";
  };
  form.onsubmit=event=>{event.preventDefault();void install(typed(),type.value)};
  return {refresh(){if(dialog.open)render()},refreshVideo(list){if(dialog.open)paintHealth(list)}};
})();
