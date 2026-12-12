import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const executable = resolve(process.argv[2] ?? "target/release/brisa.exe");
const profile = await mkdtemp(resolve("target", "brisa-stremio-check-"));
const app = spawn(executable, ["--profile", profile, "--url", "brisa://player"], {
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --autoplay-policy=no-user-gesture-required" },
  windowsHide: true, stdio: "ignore",
});

let ws, id = 0;
const jobs = new Map(), failures = [], requests = [], diagnosticLogs = [];
const opaqueId = "match:season/2026?final";
const encodedId = encodeURIComponent(opaqueId);
const fixtureHost = "sports-fixture.example";
const legacyHost = "legacy-fixture.example";
const competitionCatalogs = [
  ["sports_live", "Ao vivo"], ["sports_channels", "Canais"], ["sports_today", "Hoje"],
  ["sports_football", "Futebol"], ["league-premier", "Campeonato Premier"],
];

async function until(fn, label, tries = 180) {
  let error;
  for (let attempt = 0; attempt < tries; attempt++) {
    try { const value = await fn(); if (value) return value; } catch (caught) { error = caught; }
    await delay(150);
  }
  throw Error(label + (error ? " — " + error.message : ""));
}

function send(method, params = {}) {
  const requestId = ++id;
  return new Promise((ok, bad) => {
    const timer = setTimeout(() => { jobs.delete(requestId); bad(Error(method + " timed out")); }, 10000).unref();
    jobs.set(requestId, [ok, bad, timer]);
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
}

async function run(expression) {
  const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
  return response.result.value;
}

const select = (field, value) => run(`(()=>{const e=get(${JSON.stringify(field)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));return e.value})()`);
const importAddon = host => run(`(()=>{get('source-url').value='https://${host}/manifest.json';get('source-form').requestSubmit(get('install-list'))})()`);
const titles = () => run("[...get('items').querySelectorAll('button.catalog-entry strong')].map(e=>e.textContent)");
const optionLabels = () => run("[...get('addon-catalog').options].map(option=>option.textContent)");
const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);

function jsonResponse(payload) {
  return [[{ name: "Access-Control-Allow-Origin", value: "*" }, { name: "Content-Type", value: "application/json" }],
    Buffer.from(JSON.stringify(payload)).toString("base64")];
}

function fixture(url) {
  const parsed = new URL(url);
  const path = parsed.pathname;
  if (parsed.hostname === legacyHost && path.endsWith(".mp4")) {
    requests.push({ kind: "media-attempt", path });
    return null; // Simulate unavailable media without contacting the provider.
  }
  if (parsed.hostname === fixtureHost && path === "/manifest.json") {
    requests.push({ host: parsed.hostname, kind: "manifest" });
    return {
      id: "community.sports.fly", version: "1.3.0", name: "Sports Streams (fixture)",
      behaviorHints: { configurationRequired: true },
      types: ["sport"], resources: ["catalog", { name: "meta", types: ["sport"] }, "stream"],
      catalogs: competitionCatalogs.map(([catalogId, name]) => ({ type: "sport", id: catalogId, name,
        extra: [{ name: "search", isRequired: false }, { name: "skip", isRequired: false }] })),
    };
  }
  if (parsed.hostname === legacyHost && path === "/manifest.json") return {
    id: "legacy.compat.fixture", version: "1.0.0", name: "Compatibilidade legada",
    types: ["movie", "series", "tv", "custom_event"], idPrefixes: ["tt", "tv:"],
    resources: [{ name: "catalog", types: ["movie", "series", "tv", "custom_event"] },
      { name: "meta", types: ["movie", "series", "tv", "custom_event"] }, "stream"],
    catalogs: ["movie", "series", "tv", "custom_event"].map(type => ({ type, id: `${type}-catalog`, name: `Catálogo ${type}`, extra: ["movie", "series"].includes(type) ? ["search"] : [] }))
      .concat({ type: "series", id: "globoplay", name: "Globoplay · Séries", extra: [{name:"skip"}] }),
  };
  if (parsed.hostname === fixtureHost && path.startsWith("/catalog/")) {
    const [, , , rawCatalogId, rawExtras] = path.split("/");
    const catalogId = rawCatalogId?.replace(/\.json$/u, "");
    const extras = new URLSearchParams(rawExtras?.replace(/\.json$/u, ""));
    const skip = Number(extras.get("skip") ?? 0);
    const search = extras.get("search");
    requests.push({ host: parsed.hostname, path, search, skip });
    if (catalogId === "sports_live") return { metas: [] };
    if (catalogId === "sports_channels" || catalogId === "sports_today" || catalogId === "sports_football" || catalogId === "league-premier") {
      if (search && !search.toLowerCase().includes("final")) return { metas: [] };
      const metas = [{ id: opaqueId, type: "sport", name: skip ? "Final da temporada — página 2" : "Final da temporada", poster: "https://img.example/match.jpg" }];
      if (skip) metas[0].id = "match:season/2026?page-2";
      return { metas };
    }
  }
  if (parsed.hostname === fixtureHost && path.startsWith("/meta/sport/")) {
    requests.push({ host: parsed.hostname, path, kind: "meta" });
    return { meta: { id: opaqueId, type: "sport", name: "Final da temporada", description: "Partida de teste" } };
  }
  if (parsed.hostname === fixtureHost && path.startsWith("/stream/sport/")) {
    requests.push({ host: parsed.hostname, path, kind: "stream" });
    return { streams: [{ name: "Fonte externa de teste", externalUrl: "https://video.example/watch" }] };
  }
  if (parsed.hostname === legacyHost && path.startsWith("/catalog/")) {
    const [, , type, rawCatalogId] = path.split("/");
    const catalogId = rawCatalogId?.replace(/\.json$/u, "");
    const ids = { movie: "ttmovie/opaque", series: "ttseries/opaque", tv: "tv:channel/opaque", custom_event: "event-id/no-prefix" };
    if (catalogId === "globoplay") return { metas: path.includes("skip=92")
      ? [{ id: "ttnovela", name: "O Rei do Gado" }]
      : Array.from({length:127}, (_, i) => ({ id: "tt" + (i % 92), name: "Novela " + (i % 92) })) };
    if (path.includes("search=")) return { metas: type === "series"
      ? [{ id: "ttfixture", type, name: "O Rei do Gado" }] : [] };
    const safeId = ids[type];
    requests.push({ host: parsed.hostname, path, kind: "legacy-catalog" });
    return { metas: [{ type, id: safeId, name: `${catalogId} item` }] };
  }
  if (parsed.hostname === legacyHost && path.startsWith("/meta/")) {
    const [, , type, rawId] = path.split("/");
    const id = decodeURIComponent(rawId.replace(/\.json$/u, ""));
    requests.push({ host: parsed.hostname, path, kind: "legacy-meta", type, id });
    return { meta: { type, id, name: `${type} metadata`, ...(type === "series"
      ? { videos: [{ id: "ttEpisode/season-1", title: "Episódio um", season: 1, episode: 1 },
        { id: "ttEpisode/season-2", title: "Nova temporada", season: 2, episode: 1 }] } : {}) } };
  }
  if (parsed.hostname === legacyHost && path.startsWith("/stream/")) {
    const [, , type, rawId] = path.split("/");
    requests.push({ host: parsed.hostname, path, kind: "legacy-stream", type,
      id: decodeURIComponent(rawId.replace(/\.json$/u, "")) });
    if (type === "series" && requests.filter(r => r.id === "ttEpisode/season-2").length > 1)
      return { streams: [{ name: "Retomar", url: `https://${legacyHost}/resume.mp4?token=temporary` }] };
    if (type === "movie") return { streams: [
      { name: "720p", url: `https://${legacyHost}/low.mp4` },
      { name: "1080p", url: `https://${legacyHost}/high.mp4` },
    ] };
    return { streams: [{ name: `Fonte de ${type}`, externalUrl: "https://video.example/watch" }] };
  }
  return null;
}

try {
  const port = await until(async () => Number((await readFile(join(profile, "EBWebView", "DevToolsActivePort"), "utf8")).split("\n")[0]), "WebView debug port");
  const tab = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(entry => entry.url === "https://brisa.invalid/player"), "player tab");
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data), job = jobs.get(message.id);
    if (message.method === "Runtime.exceptionThrown") failures.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled") diagnosticLogs.push(message.params.args.map(argument => argument.value ?? argument.description ?? "").join(" "));
    if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = message.params;
      const payload = fixture(request.url);
      if (!payload) {
        void send("Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(error => failures.push(error.message));
        return;
      }
      const [responseHeaders, body] = jsonResponse(payload);
      void send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders, body }).catch(error => failures.push(error.message));
    }
    if (!job) return;
    jobs.delete(message.id); clearTimeout(job[2]);
    message.error ? job[1](Error(message.error.message)) : job[0](message.result);
  });
  await once(ws, "open");
  await send("Runtime.enable"); await send("Network.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: `https://${fixtureHost}/*` }, { urlPattern: `https://${legacyHost}/*` }] });
  await until(() => run("typeof playlists !== 'undefined' && catalog.length>10"), "Brisa Play ready");

  // Test more than one renderer without contacting real network devices.
  assert.deepEqual(await run(`(async () => {
    const original = window.fetch;
    try {
      tvDialog.showModal();
      tvRequest = {id: 42, state: session};
      window.fetch = async () => ({json: async () => ["Sala", "Quarto"]});
      await pollTv(tvRequest);
      return Array.from(tvDevices.children, button => button.textContent);
    } finally {
      window.fetch = original;
      tvRequest = null;
      tvDevices.replaceChildren();
      tvDialog.close();
    }
  })()`), ["Sala", "Quarto"]);
  // Sports Streams is catalog-capable even with configurationRequired, and catalog data is type-driven.
  await importAddon(fixtureHost);
  await until(async () => (await optionLabels()).includes("Ao vivo"), "sport manifest imported");
  const sportsOptions = await optionLabels();
  for (const [, label] of competitionCatalogs) assert.ok(sportsOptions.includes(label), `missing catalog: ${label}`);
  assert.equal((await titles()).length, 0, "an empty initial catalog should still leave its selector usable");
  assert.equal(await run("get('addon-catalog-label').hidden"), false);

  await select("addon-catalog", "1");
  await until(async () => (await titles()).includes("Final da temporada"), "sport channel catalog");
  await click("button.catalog-entry");
  await until(() => run(`document.querySelector('.title-meta') !== null`), "sport item preview");
  await until(() => requests.some(request => request.kind === "meta"), "meta resource queried");
  await until(() => requests.some(request => request.kind === "stream"), "stream resource queried");
  assert.ok(requests.some(request => request.kind === "meta" && request.path.includes(`/meta/sport/${encodedId}.json`)), "meta id must remain opaque and URL encoded");
  assert.ok(requests.some(request => request.kind === "stream" && request.path.includes(`/stream/sport/${encodedId}.json`)), "stream id must remain opaque and URL encoded");

  // The declared search and skip extras must be sent to the catalog endpoint.
  await run("get('search').value='final';get('search').dispatchEvent(new Event('input',{bubbles:true}))");
  await until(() => requests.some(request => request.host === fixtureHost && request.search === "final"), "search extra sent");
  await until(() => run("playlists.get(playlistFilter.value)?.addon?.query==='final' && !activeImport"), "search results imported");
  await run("get('more-items').hidden ? false : get('more-items').click();true");
  await until(() => requests.some(request => request.host === fixtureHost && request.search === "final" && request.skip > 0),
    "search and skip combined in the catalog request");
  await until(async () => (await titles()).includes("Final da temporada — página 2"), "matched second page rendered");

  // Existing content types plus an unrelated custom type still import and render.
  await run("get('search').value='';get('search').dispatchEvent(new Event('input',{bubbles:true}))");
  await until(() => run("playlists.get(playlistFilter.value)?.addon?.query==='' && !activeImport"), "previous addon search cleared");
  await importAddon(legacyHost);
  await until(async () => (await optionLabels()).includes("Catálogo custom_event"), "legacy manifest imported");
  const legacyOptions = await optionLabels();
  for (const type of ["movie", "series", "tv", "custom_event"]) assert.ok(legacyOptions.includes(`Catálogo ${type}`));
  await select("addon-catalog", "0");
  await until(async () => (await titles()).includes("movie-catalog item"), "movie catalog ready");
  await run("get('search').value='O Rei do Gado';get('search').dispatchEvent(new Event('input'))");
  await until(async () => (await titles()).includes("O Rei do Gado"), "search across series and movies");
  assert.deepEqual(await run("episodeMarkers({chapters:[{title:'Abertura',start:20,end:88},{title:'Créditos',start:2200}]})"),
    { intro: { start: 20, end: 88 }, credits: 2200 });
  await run("get('search').value='';get('search').dispatchEvent(new Event('input'))");
  await until(async () => (await titles()).includes("movie-catalog item"), "restore catalog after search");
  await select("addon-catalog", "3");
  await until(async () => (await titles()).includes("custom_event-catalog item"), "custom type catalog rendered");

  // Object resources do not inherit global idPrefixes; string resources do.
  await click("button.catalog-entry");
  await until(() => requests.some(request => request.kind === "legacy-meta" && request.type === "custom_event"),
    "object meta resource accepts an id outside global prefixes");
  assert.ok(!requests.some(request => request.kind === "legacy-stream" && request.type === "custom_event"),
    "string stream resource should inherit global idPrefixes and reject an unrelated id");
  await click("#close-preview");

  const openLegacyItem = async (index, label, predicate, name) => {
    await select("addon-catalog", String(index));
    await until(async () => (await titles()).includes(label), `${name} catalog loaded`);
    await click("button.catalog-entry");
    await until(() => requests.some(predicate), `${name} stream request`);
    if (name === "movie") {
      await until(() => run("get('source-options').open && session?.failed"), "manual recovery after failed sources");
      const attempts = requests.filter(r => r.kind === "media-attempt").map(r => r.path);
      assert.deepEqual([...new Set(attempts)], ["/high.mp4", "/low.mp4"]);
      await click("#stop");
    } else await click("#close-preview");
  };
  await openLegacyItem(0, "movie-catalog item",
    request => request.kind === "legacy-stream" && request.type === "movie" && request.id === "ttmovie/opaque", "movie");
  await select("addon-catalog", "1");
  await until(async () => (await titles()).includes("series-catalog item"), "series catalog loaded");
  await click("button.catalog-entry");
  await until(() => requests.some(request => request.kind === "legacy-meta" && request.type === "series"), "series metadata");
  await until(() => run("get('addon-episodes').querySelector('button') !== null"), "series episode selector");
  assert.equal(await run("get('addon-episodes').querySelector('select').options.length"), 2);
  await until(() => requests.some(request => request.kind === "legacy-stream" && request.type === "series"
    && request.id === "ttEpisode/season-1"), "series episode stream uses episode id");
  await run("const seasons=get('addon-episodes').querySelector('select');seasons.selectedIndex=1;seasons.dispatchEvent(new Event('change'))");
  await click("#addon-episodes button");
  await until(() => requests.some(request => request.kind === "legacy-stream" && request.id === "ttEpisode/season-2"), "season change");
  await click("#close-preview");
  await openLegacyItem(2, "tv-catalog item",
    request => request.kind === "legacy-stream" && request.type === "tv" && request.id === "tv:channel/opaque", "tv channel");

  await select("addon-catalog", "4");
  await until(async () => (await titles()).includes("Novela 0"), "first 92 series");
  await run("get('search').value='o rei';get('search').dispatchEvent(new Event('input'))");
  await until(async () => (await titles()).includes("O Rei do Gado"), "partial search on page two");
  assert.equal(await run("get('addon-catalog').value"), "4");
  // Simulate a saved timestamp, then reload while a different catalog is selected.
  await run(`(() => {
    const id = "ttseries/opaque", episodeId = "ttEpisode/season-2";
    const series = { id, episodeId, title: "Test", origin: "https://${legacyHost}", providerId: "legacy.compat.fixture" };
    const historyKey = "series:" + JSON.stringify([id, episodeId]);
    Object.defineProperties(video, {currentTime:{value:754},duration:{value:2700}});
    rememberPosition({historyKey, entry:{title:"Test T2",mediaInfo:{episodeContext:{resume:series}}}}, true);
  })()`);
  await send("Page.reload", { ignoreCache: true });
  await until(() => run("get('resume-shelf').textContent.includes('12:34')"), "saved episode after reload");
  await click("#resume-shelf button.catalog-entry");
  await until(() => run("session?.position === 754"), "resume at 12:34");
  assert.equal(await run("session.entry.mediaInfo.episodeContext.episode.id"), "ttEpisode/season-2");
  assert.equal(await run("localStorage.getItem(HISTORY_KEY).includes('temporary')"), false);
  await click("#stop");
  // An old saved profile has configurationRequired=true and unversioned streamSpecs.
  // Restarting the WebView must re-read its catalog instead of leaving it permanently pending.
  const sportsKey = `all https://${fixtureHost}/manifest.json`;
  await run(`localStorage.setItem('brisa-play-playlists-v2',${JSON.stringify(JSON.stringify([
    { title: "Sports Streams salvo", url: `https://${fixtureHost}/manifest.json`, mode: "all",
      configurationRequired: true, streamSpecs: [{ types: ["sport"] }] },
  ]))});localStorage.setItem('brisa-play-library-view-v1',${JSON.stringify(JSON.stringify({ view: "mine", list: sportsKey }))})`);
  const manifestsBeforeRestore = requests.filter(request => request.host === fixtureHost && request.kind === "manifest").length;
  await send("Page.enable");
  await send("Page.reload", { ignoreCache: true });
  await until(() => requests.filter(request => request.host === fixtureHost && request.kind === "manifest").length > manifestsBeforeRestore,
    "old sports profile re-read manifest");
  await until(async () => (await optionLabels()).includes("Ao vivo"), "old sports profile catalogs restored");
  assert.equal(await run("JSON.parse(localStorage.getItem('brisa-play-playlists-v2'))[0].streamSpecVersion"), 2,
    "restored addon should be saved with the current stream spec version");
  await run("globalThis.brisaAddonDiagnostics=true;get('refresh-list').click()");
  await until(() => diagnosticLogs.some(line => line.includes("Brisa Play / complementos / manifesto lido")), "opt-in diagnostics emitted");
  const addonLogs = diagnosticLogs.filter(line => line.includes("Brisa Play / complementos /"));
  assert.ok(addonLogs.length > 0);
  assert.ok(addonLogs.every(line => !line.includes(fixtureHost) && !line.includes(opaqueId) && !line.includes(encodedId)),
    "diagnostics must omit URLs and content IDs");
  await click("#list-info");
  assert.equal(await run("get('list-dialog').open && get('list-url').value === '' && get('confirm-list').hidden"), true);
  await click("#reveal-list");
  assert.equal(await run("get('list-url').value"), `https://${fixtureHost}/manifest.json`);
  await click("#cancel-list");
  await until(() => run("get('list-url').value === ''"), "clear revealed URL");
  await click("#remove-list");
  assert.equal(await run("document.activeElement.id"), "cancel-list");
  await click("#cancel-list");
  assert.equal(await run("get('playlist-filter').options.length"), 2);
  await click("#remove-list");
  await click("#confirm-list");
  assert.equal(await run("get('playlist-filter').options.length"), 1);
  assert.equal(await run("localStorage.getItem('brisa-play-playlists-v2')"), "[]");
  assert.deepEqual(failures, []);
  console.log("OK — sport/custom catalogs, opaque IDs, meta/stream, search/skip, movie/series-episode/tv streams, idPrefixes semantics, legacy profile recovery, and redacted diagnostics.");
} finally {
  ws?.close();
  app.kill();
}
