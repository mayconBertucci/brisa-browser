import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { emailAccount, firebaseEnabled, googleId, IdentityError, restoreFirebaseAccount, signInGoogle, updateFirebaseProfile } from "./firebase.mjs";

const port = Number(process.env.PORT ?? 8787);
const origin = new URL(process.env.BRISA_PARTY_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`);
const local = origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
if (origin.href !== origin.origin + "/" || origin.protocol !== "https:" && !local) {
  throw new Error("BRISA_PARTY_ORIGIN deve ser a origem HTTPS pública do serviço.");
}
if (process.env.RENDER_EXTERNAL_URL && (!firebaseEnabled || !googleId)) {
  throw new Error("Configure Firebase Authentication e o cliente Web do Google no painel do serviço.");
}
process.umask(0o077);
const database = firebaseEnabled ? null : new DatabaseSync(process.env.BRISA_PARTY_DB ?? "brisa-party.sqlite");
database?.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, photo TEXT NOT NULL) STRICT;`);
const lookup = database?.prepare("SELECT * FROM accounts WHERE username = ?");
const insert = database?.prepare("INSERT OR IGNORE INTO accounts VALUES (?, ?, ?, ?)");
const readProfile = database?.prepare("SELECT name AS username, photo FROM profiles WHERE id = ?");
const saveProfile = database?.prepare("INSERT INTO profiles VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, photo = excluded.photo");
const saltFallback = randomBytes(16).toString("hex");
const derive = promisify(scrypt);
const sessions = new Map();
const mediaRelayActive = new Map();
const mediaRelayTickets = new Map();
const profileWrites = new Map();
const rooms = new Map();
const throttles = new Map();
const challenges = new Map();
const desktopPairs = new Map();
const desktopOrigins = new Set(["https://brisa.invalid", "brisa-local://player", "null"]);
const sessionDuration = 12 * 60 * 60_000;
const memberTimeout = 2 * 60_000;
const roomLimit = 200;
let authInFlight = 0;

const assets = new Map([
  ["/brisa-play/", ["src/player.html", "text/html"]],
  ["/brisa-play/login/", ["party/login.html", "text/html"]],
  ["/party-entry.js", ["party/entry.js", "text/javascript"]],
  ["/center.css", ["src/center.css", "text/css"]],
  ["/player.css", ["src/player.css", "text/css"]],
  ["/play-icon.png", ["src/play-icon.png", "image/png"]],
  ["/play-icon.svg", ["src/play-icon.svg", "image/svg+xml"]],
  ["/play-icon-192.png", ["src/play-icon-192.png", "image/png"]],
  ["/play-icon-512.png", ["src/play-icon-512.png", "image/png"]],
  ["/manifest.webmanifest", ["src/manifest.webmanifest", "application/manifest+json"]],
  ["/sw.js", ["src/sw.js", "text/javascript"]],
  ["/pwa.js", ["src/pwa.js", "text/javascript"]],
  ["/player-logos.js", ["src/player-logos.js", "text/javascript"]],
  ["/player.js", ["src/player.js", "text/javascript"]],
  ["/player-bootstrap.js", ["src/player-bootstrap.js", "text/javascript"]],
  ["/party.js", ["src/party.js", "text/javascript"]],
  ["/hls.js", ["vendor/hls.js/hls.min.js", "text/javascript"]],
  ["/dash.js", ["vendor/dash.js/dash.mediaplayer.min.js", "text/javascript"]],
  ["/mpegts.js", ["vendor/mpegts.js/mpegts.js", "text/javascript"]],
  ["/player-catalog.json", ["src/player-catalog.json", "application/json"]],
].map(([path, [file, mime]]) => {
  let data = readFileSync(new URL("../" + file, import.meta.url));
  if (mime === "text/html") {
    const mode = firebaseEnabled ? 'firebase' : 'local';
    const entry = path === "/brisa-play/" ? '\n  <script src="/party-entry.js"></script>' : "";
    data = Buffer.from(data.toString().replace('<head>', `<head>\n  <meta name="brisa-party" content="${mode}">${entry}`));
  }
  return [path, { data, mime }];
}));
// avbridge's LGPL LibAV variants are downloaded at build time and served from
// this origin. Classic Workers cannot be constructed from a cross-origin CDN.
const avbridgeRoot = new URL("../vendor/avbridge/", import.meta.url);
const avbridgeMime = name => name.endsWith(".wasm") ? "application/wasm"
  : name.endsWith(".mjs") || name.endsWith(".js") ? "text/javascript" : "application/octet-stream";
function avbridgeAsset(path) {
  const match = /^\/libav\/(avbridge|webcodecs)\/([A-Za-z0-9._-]+)$/u.exec(path);
  if (match) {
    const directory = new URL("libav/" + match[1] + "/", avbridgeRoot);
    const file = new URL(encodeURIComponent(match[2]), directory);
    if (!file.pathname.startsWith(directory.pathname) || !existsSync(file)) return null;
    return { data: readFileSync(file), mime: avbridgeMime(match[2]) };
  }
  const licenseFiles = new Map([
    ["/avbridge-licenses/LICENSE", "LICENSE"],
    ["/avbridge-licenses/NOTICE.md", "NOTICE.md"],
    ["/avbridge-licenses/THIRD_PARTY_LICENSES.md", "THIRD_PARTY_LICENSES.md"],
    ["/avbridge-licenses/README.md", "libav/README.md"],
    ["/avbridge-licenses/build-libav.sh", "scripts/build-libav.sh"],
  ]);
  const relative = licenseFiles.get(path);
  if (!relative) return null;
  const file = new URL(relative, avbridgeRoot);
  return existsSync(file) ? { data: readFileSync(file), mime: relative.endsWith(".sh") ? "text/plain" : "text/markdown" } : null;
}

const iceUrls = (process.env.BRISA_PARTY_ICE ?? "").split(",").map(url => url.trim()).filter(Boolean);
if (iceUrls.some(url => !/^(?:stuns?|turns?):[a-z0-9.:[\]-]+(?:\?transport=(?:udp|tcp))?$/iu.test(url))) {
  throw new Error("BRISA_PARTY_ICE precisa conter endereços STUN ou TURN válidos.");
}
const ice = iceUrls.map(urls => urls.startsWith("stun") ? { urls } : {
  urls, username: process.env.BRISA_TURN_USER, credential: process.env.BRISA_TURN_CREDENTIAL,
});

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const token = (size = 32) => randomBytes(size).toString("hex");
const hashToken = key => createHash("sha256").update(key).digest("hex");
const fail = (status, message) => { throw new Problem(status, message); };
const jar = value => `__${local ? "" : "Host-"}brisa=${value}; Path=/; HttpOnly; SameSite=Strict${local ? "" : "; Secure"}`;
const googleCookie = name => `__${local ? "" : "Host-"}brisa-google=${name}; Path=/; HttpOnly; SameSite=Strict${local ? "" : "; Secure"}`;
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
  ...(googleId ? { "Cross-Origin-Opener-Policy": "same-origin-allow-popups" } : {}),
  "Content-Security-Policy": `default-src 'none'; manifest-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net${googleId ? " https://accounts.google.com/gsi/client" : ""}; style-src 'self'${googleId ? " https://accounts.google.com/gsi/style" : ""}; connect-src 'self' https: http:; media-src 'self' https: http: blob:; img-src 'self' https: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'${googleId ? "; frame-src https://accounts.google.com/gsi/" : ""}`,
};
function reply(res, status, value, extra = {}) {
  res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8", ...extra });
  res.end(JSON.stringify(value));
}

function throttle(key, max, window = 60_000) {
  const now = Date.now();
  if (throttles.size > 10_000 && !throttles.has(key)) fail(429, "Serviço ocupado. Tente novamente em instantes.");
  let bucket = throttles.get(key);
  if (!bucket || now >= bucket.until) {
    bucket = { count: 0, until: now + window };
    throttles.set(key, bucket);
  }
  if (++bucket.count > max) fail(429, "Muitas tentativas. Aguarde um momento.");
}

async function body(req, desktop, limit = 24_576) {
  if (desktop ? !desktopOrigins.has(req.headers.origin) : req.headers.origin !== origin.origin) fail(403, "Origem inválida.");
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") fail(415, "Envie JSON.");
  const parts = [];
  let length = 0;
  if (Number(req.headers["content-length"]) > limit) fail(413, "Pedido muito grande.");
  for await (const part of req) {
    length += part.length;
    if (length > limit) fail(413, "Pedido muito grande.");
    parts.push(part);
  }
  let result;
  try { result = JSON.parse(Buffer.concat(parts).toString()); }
  catch { fail(400, "JSON inválido."); }
  if (!result || typeof result !== "object" || Array.isArray(result)) fail(400, "Dados inválidos.");
  return result;
}

function readSession(req, desktop = false) {
  const key = desktop ? req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/u)?.[1]
    : req.headers.cookie?.split(";").map(part => part.trim())
      .find(part => part.startsWith(local ? "__brisa=" : "__Host-brisa="))?.split("=")[1];
  if (!key || !/^[0-9a-f]{64}$/u.test(key)) return null;
  const digest = hashToken(key);
  const account = sessions.get(digest);
  if (!account || account.expires < Date.now() || Boolean(account.desktop) !== desktop
      || account.parent && !sessions.has(account.parent)) return null;
  return { digest, ...account };
}

async function authenticate(req, res, data, register) {
  const username = typeof data.username === "string" ? data.username.trim().toLowerCase() : "";
  const password = data.password;
  if (!/^[a-z0-9_]{3,24}$/u.test(username) || typeof password !== "string"
      || password.length < 12 || Buffer.byteLength(password) > 512) fail(400, "Confira o usuário e a senha.");
  throttle(`auth:${req.socket.remoteAddress}`, 30);
  throttle(`user:${username}`, 8, 10 * 60_000);
  if (authInFlight >= 3 || sessions.size >= 3000) fail(429, "Serviço ocupado. Tente novamente em instantes.");
  let account = lookup.get(username);
  const salt = register ? token(16) : account?.salt ?? saltFallback;
  authInFlight++;
  let digest;
  try { digest = await derive(password, Buffer.from(salt, "hex"), 64, { N: 32768, r: 8, p: 2, maxmem: 64 * 1024 * 1024 }); }
  finally { authInFlight--; }
  if (register) {
    account = { username, id: token(12) };
    if (!insert.run(account.id, username, salt, digest.toString("hex")).changes) fail(409, "Esse nome de usuário já está em uso.");
  } else if (!account || !timingSafeEqual(digest, Buffer.from(account.hash, "hex"))) {
    fail(401, "Usuário ou senha incorretos.");
  }
  issueSession(req, res, account);
}

function profilePhoto(value) {
  if (typeof value !== "string" || value.length > 1600) return "";
  if (/^data:image\/webp;base64,UklGR[A-Za-z0-9+/]+={0,2}$/u.test(value)) return value;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/u, "");
    if (url.protocol === "https:" && !url.username && !url.password && !url.port
        && host.includes(".") && !isIP(host) && !/\.(?:localhost|local|internal|invalid|test)$/iu.test(host)) {
      url.hash = "";
      return url.href;
    }
  } catch {}
  return "";
}

function publicProfile(account) {
  return {
    accountId: account?.id ? hashToken("brisa-profile:" + account.id) : null,
    email: account?.email,
    username: account?.username ?? null,
    photo: profilePhoto(account?.photo) || profilePhoto(account?.googlePhoto),
  };
}

function syncProfile(account) {
  const profile = publicProfile(account);
  for (const active of sessions.values()) {
    if (active.id !== account.id) continue;
    active.username = profile.username;
    active.photo = profile.photo;
    if (account.googlePhoto) active.googlePhoto = account.googlePhoto;
  }
  for (const room of rooms.values()) {
    for (const member of room.members.values()) {
      if (member.accountId === account.id) {
        member.name = member.alias || profile.username;
        member.photo = profile.photo;
      }
    }
  }
  return profile;
}

async function changeProfile(account, data) {
  throttle(`profile:${account.id}`, 8);
  const patch = {};
  if (Object.hasOwn(data, "username")) {
    const name = typeof data.username === "string" ? data.username.replace(/[\p{C}]/gu, "").trim() : "";
    if (!name || name.length > 48) fail(400, "Informe um nome de até 48 caracteres.");
    patch.username = name;
  }
  if (Object.hasOwn(data, "photo")) {
    if (typeof data.photo !== "string") fail(400, "Informe uma foto válida.");
    const value = data.photo.trim();
    patch.photo = profilePhoto(value);
    if (value && !patch.photo) fail(400, "Informe uma foto válida.");
  }
  if (!Object.keys(patch).length) fail(400, "Informe um nome ou uma foto.");
  // Serialize writes per account. A second device may be changing the other
  // field; use the current session instead of the request's earlier snapshot.
  const previous = profileWrites.get(account.id);
  const write = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
    const active = sessions.get(account.digest);
    if (!active || active.expires < Date.now()) fail(401, "Entre novamente para editar seu perfil.");
    if (firebaseEnabled) {
      const saved = await updateFirebaseProfile(active.refresh, active.id, patch);
      active.refresh = saved.refresh;
      if (saved.googlePhoto) active.googlePhoto = saved.googlePhoto;
    } else {
      saveProfile.run(active.id, patch.username ?? active.username, patch.photo ?? active.photo);
    }
    return syncProfile({ ...active, ...patch });
  });
  profileWrites.set(account.id, write);
  try { return await write; }
  finally { if (profileWrites.get(account.id) === write) profileWrites.delete(account.id); }
}

function assertFirebaseProject(identity, account, project) {
  let claims;
  try { claims = JSON.parse(Buffer.from(identity.idToken.split(".")[1], "base64url").toString("utf8")); }
  catch {}
  if (!claims || claims.aud !== project) {
    console.error("Firebase project mismatch:", { configuredProject: project, tokenAudience: claims?.aud || "UNKNOWN" });
    fail(503, "O BRISA_FIREBASE_PROJECT_ID no Render não corresponde ao projeto Firebase usado no login.");
  }
  if (claims.sub !== account.id) fail(401, "A sessão do Google pertence a outra conta. Entre novamente.");
  if (claims.email_verified !== true) fail(403, "Verifique o e-mail da conta Google para usar a sincronização.");
}

// The authenticated Firebase UID, never a caller-supplied path, selects the document.
async function libraryRequest(account, data) {
  const project = process.env.BRISA_FIREBASE_PROJECT_ID;
  if (!firebaseEnabled || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(project || "")) {
    fail(503, "A sincronização ainda não está configurada neste servidor.");
  }
  throttle("library:" + account.id, 12);
  if (account.accountId !== data.accountId) fail(403, "A conta mudou. Abra o perfil novamente.");
  const writing = data.action === "save";
  if (!writing && data.action !== "read") fail(400, "Ação inválida.");
  const validPayload = value => typeof value === "string" && value.length <= 410000
    && /^v[23]\.[A-Za-z0-9+/]*={0,2}$/u.test(value);
  const validStoredPayload = value => validPayload(value)
    || typeof value === "string" && value.length <= 410000 && /^v1\.[A-Za-z0-9+/]{64,}={0,2}$/u.test(value);
  if (writing && (!validPayload(data.payload) || typeof data.revision !== "string"
      || (data.revision && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/u.test(data.revision)))) {
    fail(400, "Cópia inválida ou muito grande.");
  }
  const identity = await restoreFirebaseAccount(account.refresh);
  const active = sessions.get(account.digest);
  if (!active || active.expires < Date.now() || identity.id !== account.id || identity.email !== account.email) {
    fail(401, "Entre novamente para sincronizar.");
  }
  active.refresh = identity.refresh;
  assertFirebaseProject(identity, account, project);
  const url = new URL("https://firestore.googleapis.com/v1/projects/" + project
    + "/databases/(default)/documents/brisaLibraries/" + encodeURIComponent(account.id));
  if (writing) {
    if (data.revision) url.searchParams.set("currentDocument.updateTime", data.revision);
    else url.searchParams.set("currentDocument.exists", "false");
  }
  const response = await fetch(url, {
    method: writing ? "PATCH" : "GET",
    headers: { Authorization: "Bearer " + identity.idToken, "Content-Type": "application/json" },
    body: writing ? JSON.stringify({ fields: { payload: { stringValue: data.payload } } }) : undefined,
    signal: AbortSignal.timeout(10000), redirect: "error",
  });
  const result = await response.json();
  if (!writing && response.status === 404 && result.error?.status === "NOT_FOUND") return { revision: "", payload: "" };
  if (writing && ["FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED", "NOT_FOUND"].includes(result.error?.status)) {
    fail(409, "Outra alteração ocorreu. Sincronize novamente.");
  }
  if (!response.ok) {
    const status = result.error?.status;
    console.warn("Firestore library request failed:", writing ? "write" : "read", response.status,
      status || "UNKNOWN", result.error?.message || "");
    if (response.status === 403 || status === "PERMISSION_DENIED") {
      fail(403, "O Firestore recusou o acesso. Confirme se firestore.rules foi publicado no mesmo projeto Firebase configurado no Render e tente novamente.");
    }
    if (response.status === 401 || status === "UNAUTHENTICATED") {
      fail(401, "A sessão do Google expirou. Saia e entre novamente para sincronizar.");
    }
    if (response.status === 429 || status === "RESOURCE_EXHAUSTED") {
      fail(429, "O limite temporário do Firebase foi atingido. Aguarde um pouco e tente novamente.");
    }
    fail(503, "Falha no Firestore (" + (status || response.status) + ").");
  }
  const payload = result.fields?.payload?.stringValue;
  if (!result.updateTime || !validStoredPayload(payload)) fail(503, "O Firestore retornou uma cópia inválida.");
  return { revision: result.updateTime, payload };
}

function issueSession(req, res, account, extraCookies = []) {
  if (sessions.size >= 3000) fail(429, "Serviço ocupado. Tente novamente em instantes.");
  const profile = syncProfile({ ...account, ...readProfile?.get(account.id) });
  const old = readSession(req);
  if (old) revoke(old);
  const key = token();
  sessions.set(hashToken(key), { id: account.id, ...profile, googlePhoto: account.googlePhoto,
    expires: Date.now() + sessionDuration, refresh: account.refresh });
  reply(res, 200, { ...profile, ...(account.created && { created: true }) }, {
    "Set-Cookie": [jar(key) + "; Max-Age=43200", ...extraCookies],
  });
}

async function hostedAuth(req, res, path, data) {
  throttle(`auth:${networkKey(req)}`, 30);
  if (path !== "/api/google") fail(403, "O acesso ao Brisa Play exige uma conta Google.");
  if (path === "/api/google") {
    const name = local ? "__brisa-google=" : "__Host-brisa-google=";
    const nonce = req.headers.cookie?.split(";").map(item => item.trim()).find(item => item.startsWith(name))?.slice(name.length);
    const digest = nonce && hashToken(nonce);
    const expires = digest && challenges.get(digest);
    if (!expires || expires < Date.now()) fail(400, "Reabra o login com Google e tente novamente.");
    challenges.delete(digest);
    const account = await signInGoogle(data.credential, { rawNonce: nonce, expectedNonce: digest }, origin.origin);
    issueSession(req, res, account, [googleCookie("") + "; Max-Age=0"]);
    return;
  }
  const key = typeof data.email === "string" ? data.email.trim().toLowerCase().slice(0, 254) : "";
  throttle(`email:${key}`, 7, 10 * 60_000);
  const { account, notice } = await emailAccount(data, path.slice(5));
  if (account) issueSession(req, res, account);
  else reply(res, 200, { notice });
}

function networkKey(req) {
  if (process.env.RENDER_EXTERNAL_URL) {
    const forwarded = req.headers["x-forwarded-for"]?.split(",").at(-1)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return req.socket.remoteAddress;
}

// Only store opaque account IDs and the display names used for requests.
const friendsDb = database ?? new DatabaseSync(process.env.BRISA_PARTY_DB ?? "brisa-party.sqlite");
friendsDb.exec(`
  CREATE TABLE IF NOT EXISTS friend_profiles (
    owner TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS friendships (
    id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, expires INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS friend_sender ON friendships(sender);
  CREATE INDEX IF NOT EXISTS friend_recipient ON friendships(recipient);
  CREATE INDEX IF NOT EXISTS friend_expiry ON friendships(expires);
`);
// Rooms live in this process. Invitations survive a reconnect, but never a room.
const invitations = new Map();
function activeInvitation(id, now) {
  const invite = invitations.get(id);
  if (!invite) return;
  const room = rooms.get(invite.code);
  const host = room?.members.get(invite.session);
  if (invite.expires > now && host?.peer === invite.peer && host.seen >= now - memberTimeout) return invite;
  invitations.delete(id);
}

function localFriendsRequest(account, data) {
  const owner = account.accountId, now = Date.now();
  if (owner !== data.accountId) fail(403, "A conta mudou. Abra a lista novamente.");
  throttle("friends:" + owner, 40);
  friendsDb.prepare("DELETE FROM friendships WHERE expires <= ?").run(now);
  friendsDb.prepare(`INSERT INTO friend_profiles VALUES (?, ?, ?)
    ON CONFLICT(owner) DO UPDATE SET name = excluded.name`).run(owner, token(10), account.username);
  const list = friendsDb.prepare(`SELECT f.id, f.sender, f.recipient, f.expires, p.name
    FROM friendships f JOIN friend_profiles p ON p.owner = CASE WHEN f.sender = ? THEN f.recipient ELSE f.sender END
    WHERE f.sender = ? OR f.recipient = ? ORDER BY f.expires DESC, p.name`);
  const contacts = () => list.all(owner, owner, owner);
  if (data.action === "request") {
    throttle("friend-request:" + owner, 10);
    const code = typeof data.code === "string" ? data.code.trim().toLowerCase() : "";
    const target = friendsDb.prepare("SELECT owner FROM friend_profiles WHERE code = ?").get(code)?.owner;
    if (!target || target === owner) fail(400, "Confira o código de amizade de outra pessoa.");
    if (contacts().some(row => row.sender === target || row.recipient === target)) fail(409, "Essa pessoa já está na lista.");
    const count = friendsDb.prepare("SELECT count(*) AS n FROM friendships WHERE sender = ? OR recipient = ?");
    if ([owner, target].some(user => count.get(user, user).n >= 100)) fail(409, "Limite de amizades e pedidos atingido.");
    friendsDb.prepare("INSERT INTO friendships VALUES (?, ?, ?, ?)").run(token(12), owner, target, now + 7 * 86400000);
  } else if (data.action !== "list") {
    const row = contacts().find(item => item.id === data.id);
    if (!row) fail(404, "Pedido ou amizade indisponível.");
    if (data.action === "remove") {
      friendsDb.prepare("DELETE FROM friendships WHERE id = ?").run(row.id);
      invitations.delete(row.id);
    } else if (data.action === "accept" && row.expires && row.recipient === owner) {
      friendsDb.prepare("UPDATE friendships SET expires = NULL WHERE id = ?").run(row.id);
    } else if (data.action === "invite" && !row.expires) {
      throttle("room-invite:" + owner, 12);
      const { room, member } = roomFor(account, data.code);
      if (hostPeer(room) !== member.peer) fail(403, "Apenas o anfitrião pode convidar.");
      if (activeInvitation(row.id, now)) fail(409, "Já existe um convite pendente.");
      invitations.set(row.id, { id: token(12), to: row.sender === owner ? row.recipient : row.sender,
        code: room.code, session: account.digest, peer: member.peer, expires: now + 15 * 60000 });
    } else if (data.action === "dismiss" && activeInvitation(row.id, now)?.id === data.invitation) {
      invitations.delete(row.id);
    } else fail(409, "Ação indisponível. Atualize a lista.");
  }
  return {
    code: friendsDb.prepare("SELECT code FROM friend_profiles WHERE owner = ?").get(owner).code,
    contacts: contacts().map(({ id, name, sender, expires }) => {
      const invite = activeInvitation(id, now);
      return { id, name, status: !expires ? "friend" : sender === owner ? "sent" : "received",
        invitation: invite && { id: invite.id, incoming: invite.to === owner, expires: invite.expires } };
    }),
  };
}



function firestoreFields(values) {
  const fields = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined) fields[key] = { nullValue: null };
    else if (typeof value === "boolean") fields[key] = { booleanValue: value };
    else if (typeof value === "number") fields[key] = { integerValue: String(Math.trunc(value)) };
    else fields[key] = { stringValue: String(value) };
  }
  return fields;
}

function firestoreData(document) {
  const fields = document?.fields ?? {};
  const value = item => item?.stringValue ?? item?.integerValue ?? item?.booleanValue ?? null;
  return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, value(item)]));
}

async function friendsFirestore(account, data) {
  const identity = await restoreFirebaseAccount(account.refresh);
  const active = sessions.get(account.digest);
  if (active && active.id === account.id) active.refresh = identity.refresh;
  const project = process.env.BRISA_FIREBASE_PROJECT_ID;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(project || "")) {
    fail(503, "A busca e a sincronização de amigos precisam do Firestore configurado.");
  }
  assertFirebaseProject(identity, account, project);
  const base = "https://firestore.googleapis.com/v1/projects/" + project + "/databases/(default)/documents";
  async function request(path, method = "GET", data) {
    let response;
    try {
      response = await fetch(base + path, {
        method, headers: { Authorization: "Bearer " + identity.idToken, "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(9000), redirect: "error",
      });
    } catch { fail(503, "Não foi possível conectar ao serviço de amigos. Tente novamente."); }
    const result = await response.json().catch(() => ({}));
    if (response.status === 404) return null;
    if (!response.ok) {
      console.warn("Firestore friends request failed:", response.status, result.error?.status ?? "UNKNOWN", result.error?.message ?? "");
      fail(response.status === 429 ? 429 : response.status >= 500 ? 503 : 502,
        "Não foi possível sincronizar seus amigos. Tente novamente.");
    }
    return result;
  }
  async function query(collection, filters, orderBy, limit = 100) {
    const structuredQuery = { from: [{ collectionId: collection }], where: filters, limit };
    if (orderBy) structuredQuery.orderBy = [{ field: { fieldPath: orderBy }, direction: "ASCENDING" }];
    const result = await request(":runQuery", "POST", { structuredQuery });
    return (Array.isArray(result) ? result : []).map(item => item.document).filter(Boolean);
  }
  const owner = account.id;
  const ownerAccountId = account.accountId;
  const profilePath = "/brisaFriendProfiles/" + encodeURIComponent(owner);
  let profile = firestoreData(await request(profilePath));
  const code = profile.friendCode || token(10);
  const displayName = (account.username || "Participante").replace(/[\p{C}]/gu, "").trim().slice(0, 48);
  await request(profilePath + "?updateMask.fieldPaths=accountId&updateMask.fieldPaths=displayName&updateMask.fieldPaths=displayNameLower&updateMask.fieldPaths=photo&updateMask.fieldPaths=friendCode",
    "PATCH", { fields: firestoreFields({ accountId: ownerAccountId, displayName, displayNameLower: displayName.toLocaleLowerCase("pt-BR"), photo: account.photo || "", friendCode: code }) });

  const ownerFilter = { compositeFilter: { op: "OR", filters: [
    { fieldFilter: { field: { fieldPath: "sender" }, op: "EQUAL", value: { stringValue: owner } } },
    { fieldFilter: { field: { fieldPath: "recipient" }, op: "EQUAL", value: { stringValue: owner } } },
  ] } };
  const edges = await query("brisaFriendships", ownerFilter, null);
  const edgeData = edges.map(document => ({ id: document.name.split("/").at(-1), ...firestoreData(document) }));
  const byAccount = new Map();
  for (const edge of edgeData) {
    const other = edge.sender === owner ? edge.recipient : edge.sender;
    if (other) byAccount.set(other, edge);
  }
  const profileFor = async uid => firestoreData(await request("/brisaFriendProfiles/" + encodeURIComponent(uid)));
  const now = Date.now();

  if (data.action === "search") {
    const term = typeof data.query === "string" ? data.query.replace(/[\p{C}]/gu, "").trim().slice(0, 48) : "";
    if (term.length < 2) fail(400, "Digite pelo menos 2 caracteres para buscar pessoas.");
    throttle("friend-search:" + ownerAccountId, 20);
    const lower = term.toLocaleLowerCase("pt-BR");
    const docs = await query("brisaFriendProfiles", { compositeFilter: { op: "AND", filters: [
      { fieldFilter: { field: { fieldPath: "displayNameLower" }, op: "GREATER_THAN_OR_EQUAL", value: { stringValue: lower } } },
      { fieldFilter: { field: { fieldPath: "displayNameLower" }, op: "LESS_THAN_OR_EQUAL", value: { stringValue: lower + "\uf8ff" } } },
    ] } }, "displayNameLower", 20);
    const results = docs.map(document => {
      const uid = document.name.split("/").at(-1), item = firestoreData(document);
      const edge = byAccount.get(uid);
      return { accountId: item.accountId, name: item.displayName, photo: item.photo || "",
        status: uid === owner ? "self" : !edge ? "available" : edge.status === "accepted" ? "friend"
          : edge.sender === owner ? "sent" : "received" };
    }).filter(item => item.status !== "self");
    return { code, contacts: [], searchResults: results };
  }

  if (data.action === "request") {
    throttle("friend-request:" + ownerAccountId, 10);
    let target = "";
    if (typeof data.targetAccountId === "string" && /^[a-f0-9]{64}$/u.test(data.targetAccountId)) {
      const matches = await query("brisaFriendProfiles", { fieldFilter: {
        field: { fieldPath: "accountId" }, op: "EQUAL", value: { stringValue: data.targetAccountId },
      } }, null, 2);
      target = matches[0]?.name.split("/").at(-1) ?? "";
    } else {
      const friendCode = typeof data.code === "string" ? data.code.trim().toLowerCase() : "";
      if (/^[a-f0-9]{20}$/u.test(friendCode)) {
        const matches = await query("brisaFriendProfiles", { fieldFilter: {
          field: { fieldPath: "friendCode" }, op: "EQUAL", value: { stringValue: friendCode },
        } }, null, 2);
        target = matches[0]?.name.split("/").at(-1) ?? "";
      }
    }
    if (!target || target === owner) fail(400, "Não encontramos essa pessoa. Confira o nome ou código.");
    const id = hashToken([owner, target].sort().join(":")).slice(0, 40);
    const edgePath = "/brisaFriendships/" + id;
    const existing = firestoreData(await request(edgePath));
    if (existing.status === "accepted") fail(409, "Essa pessoa já está na sua lista.");
    if (existing.status === "pending") fail(409, "Já existe um pedido de amizade entre vocês.");
    await request(edgePath + "?updateMask.fieldPaths=sender&updateMask.fieldPaths=recipient&updateMask.fieldPaths=status&updateMask.fieldPaths=expiresAt&updateMask.fieldPaths=updatedAt",
      "PATCH", { fields: firestoreFields({ sender: owner, recipient: target, status: "pending", expiresAt: now + 7 * 86400000, updatedAt: now }) });
    edgeData.push({ id, sender: owner, recipient: target, status: "pending", expiresAt: now + 7 * 86400000, updatedAt: now });
  } else if (data.action !== "list") {
    const row = edgeData.find(item => item.id === data.id);
    if (!row) fail(404, "Pedido ou amizade indisponível.");
    const other = row.sender === owner ? row.recipient : row.sender;
    const edgePath = "/brisaFriendships/" + row.id;
    if (data.action === "remove") {
      await request(edgePath, "DELETE");
      edgeData.splice(edgeData.indexOf(row), 1);
      invitations.delete(row.id);
    } else if (data.action === "accept" && row.status === "pending" && row.recipient === owner) {
      await request(edgePath + "?updateMask.fieldPaths=status&updateMask.fieldPaths=updatedAt&updateMask.fieldPaths=expiresAt",
        "PATCH", { fields: firestoreFields({ status: "accepted", updatedAt: now, expiresAt: null }) });
      row.status = "accepted"; row.updatedAt = now; row.expiresAt = null;
    } else if (data.action === "invite" && row.status === "accepted") {
      throttle("room-invite:" + ownerAccountId, 12);
      const { room, member } = roomFor(account, data.code);
      if (hostPeer(room) !== member.peer) fail(403, "Apenas o anfitrião pode convidar.");
      if (activeInvitation(row.id, now)) fail(409, "Já existe um convite pendente.");
      const targetProfile = await profileFor(other);
      if (!/^[a-f0-9]{64}$/u.test(targetProfile.accountId || "")) fail(409, "O perfil do amigo ainda não foi sincronizado.");
      invitations.set(row.id, { id: token(12), to: targetProfile.accountId, code: room.code, session: account.digest,
        peer: member.peer, expires: now + 15 * 60000 });
    } else if (data.action === "dismiss" && activeInvitation(row.id, now)?.id === data.invitation) {
      invitations.delete(row.id);
    } else fail(409, "Ação indisponível. Atualize a lista.");
  }

  const contacts = [];
  for (const edge of edgeData) {
    const other = edge.sender === owner ? edge.recipient : edge.sender;
    if (edge.status === "pending" && Number(edge.expiresAt) <= now) {
      await request("/brisaFriendships/" + edge.id, "DELETE");
      continue;
    }
    const person = await profileFor(other);
    const invite = activeInvitation(edge.id, now);
    let activeRoom = null;
    for (const room of rooms.values()) {
      const member = [...room.members.values()].find(item => item.accountId === other && item.seen >= now - memberTimeout);
      if (member) { activeRoom = { code: room.code, title: room.playback?.source?.title || "" }; break; }
    }
    contacts.push({ id: edge.id, name: person.displayName || "Participante", photo: person.photo || "",
      status: edge.status === "accepted" ? "friend" : edge.sender === owner ? "sent" : "received",
      onlineRoom: activeRoom, invitation: invite && { id: invite.id, incoming: invite.to === owner, expires: invite.expires } });
  }
  contacts.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  return { code, contacts };
}

async function friendsRequest(account, data) {
  const owner = account.accountId;
  if (!owner || owner !== data.accountId) fail(403, "A conta mudou. Abra a lista novamente.");
  throttle("friends:" + owner, 40);
  if (firebaseEnabled) return friendsFirestore(account, data);
  return localFriendsRequest(account, data);
}

function roomFor(account, code) {
  const room = rooms.get(code);
  const member = room?.members.get(account.digest);
  if (!member) fail(404, "Entre na sala para acessar este recurso.");
  const now = Date.now();
  if (member.seen < now - memberTimeout) {
    room.members.delete(account.digest);
    fail(404, "Sua participação expirou. Entre na sala novamente.");
  }
  member.seen = now;
  room.seen = now;
  return { room, member };
}

function prune(room, now) {
  for (const [digest, member] of room.members) {
    if (now - member.seen > memberTimeout) room.members.delete(digest);
  }
  room.signals = room.signals.filter(signal => now - signal.time < 60_000);
}

function revoke(account) {
  const invalid = new Set([account.digest]);
  for (const [digest, session] of sessions) if (session.parent === account.digest) invalid.add(digest);
  for (const digest of invalid) {
    sessions.delete(digest);
    for (const room of rooms.values()) room.members.delete(digest);
  }
}

function hostPeer(room) {
  for (const member of room.members.values()) {
    if (member.accountId === room.creator) return member.peer;
  }
  // If the creator leaves, promote the first remaining member without
  // changing the shared playback state or interrupting the room.
  const successor = room.members.values().next().value;
  if (!successor) return null;
  room.creator = successor.accountId;
  return successor.peer;
}

function addMember(room, account, alias) {
  const existing = room.members.get(account.digest);
  if (existing) { existing.seen = Date.now(); return; }
  if (room.members.size >= 6) fail(409, "Esta sala já tem seis pessoas.");
  if (room.members.size === 5 && account.id !== room.creator && !hostPeer(room)) {
    fail(409, "A última vaga está reservada para o anfitrião.");
  }
  const name = typeof alias === "string" ? alias.replace(/[\p{C}]/gu, "").trim().slice(0, 32) : "";
  room.members.set(account.digest, {
    peer: token(8), accountId: account.id, alias: name, name: name || account.username, photo: account.photo, seen: Date.now(),
  });
  room.seen = Date.now();
}

function sharedSource(value) {
  // Older/newer clients may send the add-on identity fields without the discriminator.
  // Recognize that metadata contract before considering the public-URL contract.
  const addonDescriptor = value?.kind === "addon"
    || value?.kind == null && typeof value?.type === "string" && typeof value?.id === "string"
      && (typeof value?.contentKey === "string" || typeof value?.providerId === "string");
  if (addonDescriptor) {
    const type = typeof value.type === "string" && value.type.length <= 64 && value.type.trim() === value.type
      && ![".", ".."].includes(value.type) ? value.type : "";
    const validId = item => typeof item === "string" && item.length > 0 && item.length <= 512
      && !/[\u0000-\u001f\u007f\p{Surrogate}]/u.test(item);
    const legacy = typeof value.contentKey !== "string";
    const contentKey = legacy ? type && validId(value.id) ? type + ":" + value.id : "" : value.contentKey;
    const validCoordinate = item => item == null || Number.isInteger(item) && item >= 0 && item <= 99_999;
    const canonical = /^imdb:tt\d{5,12}$/u.test(contentKey)
      || /^(?:tmdb|tvdb):(?:movie|series):\d{1,12}$/u.test(contentKey)
      || contentKey === type + ":" + value.id;
    if (!type || !validId(value.id) || !validId(contentKey) || contentKey.length > 700 || !canonical
        || value.providerId != null && !validId(value.providerId)
        || value.episodeId != null && !validId(value.episodeId)
        || !validCoordinate(value.season) || !validCoordinate(value.episode)
        || (value.season == null) !== (value.episode == null)
        || !["vod", "live"].includes(value.mode)) {
      fail(400, "A identificação do complemento compartilhado é inválida.");
    }
    const source = { kind: "addon", providerId: value.providerId ?? null, type, id: value.id, contentKey,
      episodeId: value.episodeId ?? null, season: value.season ?? null, episode: value.episode ?? null,
      mode: value.mode,
      title: typeof value.title === "string" ? value.title.replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 130) || "Vídeo" : "Vídeo" };
    const episodeKey = Number.isInteger(source.season) && Number.isInteger(source.episode)
      ? [source.season, source.episode] : source.episodeId;
    source.key = legacy
      ? JSON.stringify([source.kind, source.providerId, source.type, source.id, source.episodeId])
      : JSON.stringify([source.kind, source.contentKey, episodeKey ?? null]);
    return source;
  }
  if (!value || typeof value.url !== "string" || value.url.length > 2048 || typeof value.title !== "string"
      || !["vod", "live"].includes(value.mode)) fail(400, "Escolha um vídeo HTTPS público ou um canal HLS.");
  let url;
  try { url = new URL(value.url); }
  catch { fail(400, "Endereço de vídeo inválido."); }
  const host = url.hostname.replace(/\.$/u, "");
  const kind = /\.(m3u8|mp4|webm)$/iu.exec(url.pathname)?.[1]?.toLowerCase();
  if (url.protocol !== "https:" || url.port || url.search || url.hash || url.username || url.password
      || !host.includes(".") || isIP(host) || /\.(?:localhost|local|internal|invalid|test)$/iu.test(host)
      || url.origin === origin.origin || !kind || value.mode === "live" && kind !== "m3u8") {
    fail(400, "Compartilhe um link HTTPS público, sem parâmetros de acesso, para MP4, WebM ou HLS.");
  }
  return { kind: "url", key: url.href, url: url.href, mode: value.mode, title: value.title.trim().slice(0, 130) || host };
}

function snapshot(room, member, after) {
  const now = Date.now();
  prune(room, now);
  const host = hostPeer(room);
  return {
    code: room.code, self: member.peer, host, now,
    playback: room.playback && { ...room.playback, owner: host },
    members: [...room.members.values()].map(({ peer, name, photo, voice }) => ({ peer, name, photo, voice: !!voice })),
    messages: room.messages.filter(message => message.id > after),
    signals: room.signals.filter(signal => signal.id > after && signal.to === member.peer)
      .map(({ id, from, type, sdp }) => ({ id, from, type, sdp })),
    cursor: room.cursor, ice,
  };
}

function updatePlayback(room, data, member) {
  if (member.peer !== hostPeer(room)) fail(403, "Só o anfitrião pode controlar a reprodução.");
  const now = Date.now();
  const current = room.playback;
  if (data.action === "share") {
    const source = sharedSource(data.source);
    const position = source.mode === "vod" && Number.isFinite(data.position)
      ? Math.min(7 * 86400, Math.max(0, data.position)) : 0;
    room.playback = {
      source, paused: data.paused !== false, position, updated: now, revision: ++room.cursor, owner: member.peer,
    };
    return;
  }
  if (!current || data.source !== current.source.key) fail(409, "O vídeo da sala mudou.");
  let paused = current.paused;
  let position = current.position;
  if (!current.paused) position += (now - current.updated) / 1000;
  if (data.action === "sync") {
    if (typeof data.paused !== "boolean" || !Number.isFinite(data.position)) fail(400, "Estado de reprodução inválido.");
    position = current.source.mode === "vod" ? data.position : 0;
    paused = data.paused;
  } else if (data.action === "seek") {
    if (current.source.mode !== "vod" || ![-10, 10].includes(data.delta)) fail(400, "Salto inválido para este vídeo.");
    position += data.delta;
  } else if (["play", "pause"].includes(data.action)) paused = data.action === "pause";
  else fail(400, "Controle desconhecido.");
  room.playback = { ...current, owner: member.peer, position: Math.min(7 * 86400, Math.max(0, position)),
    paused, updated: now, revision: ++room.cursor };
}

function roomAction(code, action, account, data) {
  const { room, member } = roomFor(account, code);
  const now = Date.now();
  if (action === "state") {
    throttle(`read:${member.peer}`, 170);
    return snapshot(room, member, Number(data.after) || 0);
  }
  if (action === "leave") room.members.delete(account.digest);
  else if (action === "playback") {
    throttle(`control:${member.peer}`, 80);
    updatePlayback(room, data, member);
    return { ok: true, playback: room.playback, now: Date.now() };
  } else if (action === "chat") {
    throttle(`chat:${member.peer}`, 30);
    const message = typeof data.message === "string" ? data.message.trim() : "";
    if (!message || message.length > 500) fail(400, "Escreva uma mensagem de até 500 caracteres.");
    const original = room.messages.find(item => item.id === data.replyTo);
    const reply = original && { name: original.name, message: original.message.slice(0,120) };
    room.messages.push({ id: ++room.cursor, peer: member.peer, name: member.name, photo: member.photo, message, time: now, reply });
    if (room.messages.length > 60) room.messages.shift();
  } else if (action === "voice") {
    member.voice = data.enabled === true;
  } else if (action === "signal") {
    throttle(`voice:${member.peer}`, 45);
    if (!member.voice || !["offer", "answer"].includes(data.type) || typeof data.sdp !== "string" || data.sdp.length > 16_000
        || !/^m=audio /mu.test(data.sdp) || /^m=(?!audio )/mu.test(data.sdp)
        || ![...room.members.values()].some(peer => peer.voice && peer.peer === data.to && peer.peer !== member.peer)) {
      fail(400, "Sinal de voz inválido.");
    }
    room.signals.push({ id: ++room.cursor, time: now, to: data.to, from: member.peer, type: data.type, sdp: data.sdp });
    if (room.signals.length > 120) room.signals.shift();
  } else fail(404, "Recurso indisponível.");
  return { ok: true };
}

function desktopPair(req, route, data) {
  if (route === "/api/pair") {
    throttle(`desktop-pair:${networkKey(req)}`, 15);
    if (desktopPairs.size >= 300) fail(429, "Muitos códigos pendentes. Tente novamente.");
    const id = token(16);
    const secret = token();
    const code = id.slice(0, 6).toUpperCase();
    desktopPairs.set(id, { proof: hashToken(secret), expires: Date.now() + 5 * 60_000 });
    return { id, secret, code };
  }
  const id = typeof data.id === "string" && /^[0-9a-f]{32}$/u.test(data.id) ? data.id : "";
  const pending = desktopPairs.get(id);
  if (!pending || pending.expires < Date.now()) fail(404, "Código expirado. Gere um novo no Brisa Play.");
  if (route === "/api/approve") {
    const account = readSession(req);
    if (!account) fail(401, "Entre na sua conta antes de autorizar o Brisa Play.");
    throttle(`desktop-approve:${account.digest}`, 10);
    if (pending.account && pending.account.digest !== account.digest) fail(409, "Este código já foi autorizado.");
    pending.account = { digest: account.digest, expires: account.expires };
    return { ok: true };
  }
  if (typeof data.secret !== "string" || !/^[0-9a-f]{64}$/u.test(data.secret)
      || !timingSafeEqual(Buffer.from(pending.proof, "hex"), Buffer.from(hashToken(data.secret), "hex"))) {
    fail(403, "O código não pertence a esta sessão.");
  }
  throttle(`desktop-claim:${id}`, 50);
  const approved = pending.account;
  if (!approved) return { pending: true };
  const account = sessions.get(approved.digest);
  if (!account || account.expires < Date.now()) fail(401, "A conta saiu. Autorize novamente.");
  const signedIn = issueDesktopSession(account, approved, data.remember === true);
  desktopPairs.delete(id);
  return signedIn;
}

function issueDesktopSession(account, parent, remember) {
  if (sessions.size >= 3000) fail(429, "Serviço ocupado. Tente novamente.");
  const access = token();
  const profile = parent ? publicProfile(account) : syncProfile(account);
  sessions.set(hashToken(access), { id: account.id, ...profile, googlePhoto: account.googlePhoto, refresh: account.refresh,
    expires: parent?.expires ?? Date.now() + sessionDuration, parent: parent?.digest, desktop: true });
  return { access, ...profile, ...(remember && account.refresh && { refresh: account.refresh }) };
}


function publicMediaAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || a === 100 && b >= 64 && b <= 127
      || a === 169 && b === 254
      || a === 172 && b >= 16 && b <= 31
      || a === 192 && (b === 0 || b === 168)
      || a === 192 && b === 0 && c === 0
      || a === 192 && b === 0 && c === 2
      || a === 192 && b === 88 && c === 99
      || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)
      || a === 203 && b === 0 && c === 113);
  }
  if (family === 6) {
    const first = Number.parseInt(address.split(":")[0] || "0", 16);
    const parts = address.toLowerCase().split(":");
    return first >= 0x2000 && first <= 0x3fff
      && !address.includes("%")
      && !(parts[0] === "2001" && ["db8", "0", "2", "10", "20"].includes(parts[1]))
      && parts[0] !== "2002";
  }
  return false;
}

async function resolvePublicMediaHost(hostname) {
  const host = hostname.replace(/^\[|\]$/gu, "").replace(/\.$/u, "").toLowerCase();
  if (!host || host.length > 253 || !host.includes(".")
      || /\.(?:localhost|local|internal|invalid|test)$/u.test(host)) {
    fail(403, "Endereço de mídia não permitido.");
  }
  const records = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await dnsLookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(record => !publicMediaAddress(record.address))) {
    fail(403, "O servidor de mídia resolve para um endereço de rede não público.");
  }
  return records.find(record => record.family === 4) || records[0];
}

async function requestPublicMedia(value, method, range, requestHeaders = {}, rootOrigin = "", redirects = 0) {
  if (redirects > 5) fail(502, "A origem excedeu o limite de redirecionamentos.");
  let target;
  try { target = new URL(value); } catch { fail(400, "URL de mídia inválida."); }
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password
      || target.port && target.port !== (target.protocol === "https:" ? "443" : "80")) {
    fail(403, "Somente endereços HTTP/HTTPS públicos nas portas padrão são aceitos.");
  }
  const resolved = await resolvePublicMediaHost(target.hostname);
  const resolvedAddress = typeof resolved?.address === "string" ? resolved.address : "";
  const resolvedFamily = Number(resolved?.family) || isIP(resolvedAddress);
  if (!resolvedAddress || !resolvedFamily || isIP(resolvedAddress) !== resolvedFamily) {
    fail(502, "Não foi possível fixar um endereço IP público válido para a origem.");
  }
  const request = target.protocol === "https:" ? httpsRequest : httpRequest;
  const response = await new Promise((resolve, reject) => {
    const outgoing = request(target, {
      method,
      headers: {
        "Accept-Encoding": "identity",
        ...Object.fromEntries(Object.entries(requestHeaders).filter(([name]) => {
          const lower = name.toLowerCase();
          return target.origin === rootOrigin
            || ["user-agent", "referer", "origin", "accept"].includes(lower);
        })),
        ...(range ? { Range: range } : {}),
      },
      lookup: (_hostname, options, callback) => {
        if (typeof options === "function") callback = options;
        callback(null, resolvedAddress, resolvedFamily);
      },
      ...(target.protocol === "https:" && !isIP(target.hostname)
        ? { servername: target.hostname.replace(/^\[|\]$/gu, "") } : {}),
    }, resolve);
    outgoing.setTimeout(25_000, () => outgoing.destroy(new Error("Tempo limite ao conectar à origem.")));
    outgoing.once("error", reject);
    outgoing.end();
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
    const next = new URL(response.headers.location, target).href;
    response.resume();
    return requestPublicMedia(next, method, range, requestHeaders, rootOrigin, redirects + 1);
  }
  response.brisaMediaUrl = target.href;
  return response;
}

function relayMediaUrl(target, ticket) {
  return "/media-relay?url=" + encodeURIComponent(target) + (ticket ? "&ticket=" + encodeURIComponent(ticket) : "");
}

function rewriteHlsManifest(source, base, ticket) {
  source = source.replace(/^\uFEFF/u, "");
  const rewrite = value => {
    try {
      const url = new URL(value.trim(), base);
      if (url.protocol !== "http:" && url.protocol !== "https:") return value;
      return relayMediaUrl(url.href, ticket);
    } catch { return value; }
  };
  return source.split(/(\r?\n)/u).map(line => {
    if (!line.trim()) return line;
    if (/^\s*#/u.test(line)) {
      return line.replace(/URI=(["'])(.*?)\1/giu, (_match, quote, value) =>
        "URI=" + quote + rewrite(value) + quote);
    }
    return rewrite(line);
  }).join("");
}

function mediaRequestHeaders(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result = {};
  let total = 0;
  const forbidden = /^(?:accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|expect|host|keep-alive|proxy-.*|sec-.*|te|trailer|transfer-encoding|upgrade)$/iu;
  for (const [name, header] of Object.entries(value).slice(0, 32)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/u.test(name) || forbidden.test(name)
        || typeof header !== "string" || header.length > 4096 || /[\r\n\u0000]/u.test(header)) continue;
    total += name.length + header.length;
    if (total > 16_384) fail(413, "Os cabeçalhos da fonte excedem o limite permitido.");
    result[name] = header;
  }
  return result;
}

function activeMediaRelayTicket(id, account) {
  if (typeof id !== "string" || !/^[a-f0-9]{48}$/u.test(id)) return null;
  const ticket = mediaRelayTickets.get(id);
  if (!ticket || ticket.expires <= Date.now() || ticket.account !== account.digest) {
    if (ticket?.expires <= Date.now()) mediaRelayTickets.delete(id);
    return null;
  }
  return ticket;
}

async function relayMedia(req, res, account, target, ticketId = "") {
  throttle("media-relay:" + account.digest, 240, 60_000);
  if (target.length > 8192) fail(413, "URL de mídia muito longa.");
  let range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
    if (!match || !match[1] && !match[2]) fail(416, "Intervalo de mídia inválido.");
    const start = match[1] ? Number(match[1]) : null;
    const end = match[2] ? Number(match[2]) : null;
    if (start !== null && !Number.isSafeInteger(start)
        || end !== null && !Number.isSafeInteger(end)
        || start !== null && end !== null && end < start) {
      fail(416, "Intervalo de mídia inválido.");
    }
    const maxRange = 8 * 1024 * 1024;
    if (start !== null && start > Number.MAX_SAFE_INTEGER - maxRange) {
      fail(416, "Intervalo de mídia fora do limite seguro.");
    }
    if (start === null) {
      range = "bytes=-" + Math.min(end, maxRange);
    } else {
      range = "bytes=" + start + "-" + Math.min(end ?? start + maxRange - 1, start + maxRange - 1);
    }
  }
  const active = mediaRelayActive.get(account.digest) || 0;
  const totalActive = [...mediaRelayActive.values()].reduce((sum, count) => sum + count, 0);
  if (active >= 8 || totalActive >= 24) fail(429, "Muitas conexões de mídia simultâneas.");
  mediaRelayActive.set(account.digest, active + 1);
  try {
    const ticket = ticketId ? activeMediaRelayTicket(ticketId, account) : null;
    if (ticketId && !ticket) fail(401, "A autorização temporária da fonte expirou. Consulte as fontes novamente.");
    const requestHeaders = ticket?.headers ?? {};
    const rootOrigin = ticket?.origin ?? "";
    const upstream = await requestPublicMedia(target, req.method, range, requestHeaders, rootOrigin);
    if (req.aborted) {
      upstream.destroy();
      return;
    }
    const contentType = String(upstream.headers["content-type"] || "").toLowerCase();
    const isHlsManifest = req.method === "GET" && !range && upstream.statusCode === 200
      && (ticket?.hls && target === ticket.url
        || /mpegurl|m3u8/iu.test(contentType)
        || /\.m3u8?$/iu.test(new URL(upstream.brisaMediaUrl || target).pathname));
    if (isHlsManifest) {
      const length = Number(upstream.headers["content-length"]);
      if (Number.isFinite(length) && length > 4 * 1024 * 1024) {
        upstream.destroy();
        fail(502, "A playlist HLS excede o limite permitido.");
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of upstream) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          upstream.destroy();
          fail(502, "A playlist HLS excede o limite permitido.");
        }
        chunks.push(chunk);
      }
      const base = upstream.brisaMediaUrl || target;
      const rewritten = Buffer.from(rewriteHlsManifest(Buffer.concat(chunks).toString("utf8"), base, ticketId));
      res.writeHead(upstream.statusCode || 200, { ...headers,
        "Content-Type": ticket?.hls && target === ticket.url
          ? "application/vnd.apple.mpegurl" : upstream.headers["content-type"] || "application/vnd.apple.mpegurl",
        "Content-Length": rewritten.length,
        "Cache-Control": "no-store",
      });
      res.end(rewritten);
      return;
    }
    if (req.method === "GET" && !range) {
      const length = Number(upstream.headers["content-length"]);
      if (!Number.isSafeInteger(length) || length > 8 * 1024 * 1024) {
        upstream.destroy();
        fail(502, "A origem exige HTTP Range para evitar uma transferência integral.");
      }
    }
    if (range && upstream.statusCode !== 206 && upstream.statusCode !== 416) {
      upstream.destroy();
      fail(502, "A origem não respeitou o pedido HTTP Range; a transferência integral foi bloqueada.");
    }
    if (range && upstream.statusCode === 206) {
      const match = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/u.exec(upstream.headers["content-range"] || "");
      const returnedStart = match ? Number(match[1]) : NaN;
      const returnedEnd = match ? Number(match[2]) : NaN;
      const returnedLength = returnedEnd - returnedStart + 1;
      const requestedStart = /^bytes=(\d+)-/u.exec(range)?.[1];
      const contentLength = upstream.headers["content-length"];
      if (!match || !Number.isSafeInteger(returnedStart) || !Number.isSafeInteger(returnedEnd)
          || returnedEnd < returnedStart || returnedLength > 8 * 1024 * 1024
          || requestedStart != null && returnedStart !== Number(requestedStart)
          || contentLength != null
            && (!Number.isSafeInteger(Number(contentLength)) || Number(contentLength) !== returnedLength)) {
        upstream.destroy();
        fail(502, "A origem enviou um Content-Range inválido ou maior que o limite.");
      }
    }
    const allowed = ["content-type", "content-length", "content-range", "accept-ranges",
      "last-modified", "etag", "expires"];
    const forwarded = {};
    for (const name of allowed) {
      const value = upstream.headers[name];
      if (value != null) forwarded[name] = value;
    }
    res.writeHead(upstream.statusCode || 502, { ...headers, ...forwarded });
    if (req.method === "HEAD" || upstream.statusCode === 204 || upstream.statusCode === 304) {
      upstream.resume();
      res.end();
      return;
    }
    await new Promise(resolve => {
      let finished = false;
      let transferred = 0;
      const done = () => {
        if (finished) return;
        finished = true;
        resolve();
      };
      upstream.on("data", chunk => {
        transferred += chunk.length;
        if (transferred > 8 * 1024 * 1024) upstream.destroy(new Error("A origem excedeu o limite de Range."));
      });
      req.once("aborted", () => upstream.destroy());
      res.once("close", () => {
        if (!res.writableEnded) upstream.destroy();
        done();
      });
      res.once("finish", done);
      upstream.once("error", () => {
        if (!res.headersSent) res.writeHead(502);
        res.destroy();
        done();
      });
      upstream.pipe(res);
    });
  } finally {
    const remaining = (mediaRelayActive.get(account.digest) || 1) - 1;
    if (remaining > 0) mediaRelayActive.set(account.digest, remaining);
    else mediaRelayActive.delete(account.digest);
  }
}

const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, async (req, res) => {
  try {
    const desktop = req.url.startsWith("/api/desktop/");
    const path = desktop ? "/api/" + req.url.slice("/api/desktop/".length) : req.url;
    if (desktop) {
      const caller = req.headers.origin;
      if (!desktopOrigins.has(caller)) fail(403, "Origem inválida.");
      res.setHeader("Access-Control-Allow-Origin", caller);
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Max-Age": "300" });
        res.end();
        return;
      }
      if (req.method !== "POST") fail(405, "Use POST.");
      if (!["/api/pair", "/api/claim", "/api/session", "/api/resume", "/api/logout", "/api/profile", "/api/friends", "/api/library", "/api/create", "/api/join"].includes(path)
          && !path.startsWith("/api/r/")) fail(404, "Recurso indisponível.");
    }
    if (req.method === "GET" || req.method === "HEAD") {
      if (path.startsWith("/media-relay?")) {
        if (req.headers.origin && req.headers.origin !== origin.origin) fail(403, "Origem inválida.");
        if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") {
          fail(403, "O relay aceita somente requisições da própria aplicação.");
        }
        const account = readSession(req);
        if (!account) fail(401, "Entre na sua conta para reproduzir esta fonte.");
        const params = new URL(req.url, origin).searchParams;
        const target = params.get("url") || "";
        await relayMedia(req, res, account, target, params.get("ticket") || "");
        return;
      }
      if (path === "/health") { reply(res, 200, { ok: true }); return; }
      if (path === "/" && req.method === "GET") {
        res.writeHead(302, { ...headers, Location: "/brisa-play/" });
        res.end();
        return;
      }
      if (path === "/api/google" && googleId && req.method === "GET") {
        throttle(`challenge:${networkKey(req)}`, 15);
        if (challenges.size >= 3000) fail(429, "Serviço ocupado. Tente novamente em instantes.");
        const nonce = token(24);
        const digest = hashToken(nonce);
        challenges.set(digest, Date.now() + 10 * 60_000);
        reply(res, 200, { clientId: googleId, nonce: digest }, { "Set-Cookie": googleCookie(nonce) + "; Max-Age=600" });
        return;
      }
      const file = assets.get(path) ?? avbridgeAsset(path);
      if (file) {
        const contentType = file.mime.startsWith("image/") ? file.mime : file.mime + "; charset=utf-8";
        const assetHeaders = { ...headers, "Content-Type": contentType,
        ...(path === "/sw.js" ? { "Service-Worker-Allowed": "/brisa-play/" } : {}),
        ...(path === "/manifest.webmanifest" ? { "Cache-Control": "no-cache, must-revalidate" } : {}),
      };
        let data = file.data;
        if (file.mime === "text/html" && googleId) {
          // GIS applies the loader's nonce to the style element it creates.
          const nonce = token(16);
          data = data.toString().replace('<meta name="brisa-party" content="firebase">', `<meta name="brisa-party" content="firebase" nonce="${nonce}">`);
          assetHeaders["Content-Security-Policy"] = headers["Content-Security-Policy"]
            .replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`);
        }
        res.writeHead(200, assetHeaders);
        res.end(data);
        return;
      }
      if (path === "/api/session") {
        reply(res, 200, publicProfile(readSession(req)));
        return;
      }
    }
    if (req.method !== "POST" || !path.startsWith("/api/")) fail(404, "Página não encontrada.");
    const data = await body(req, desktop, path === "/api/library" ? 420_000
      : path === "/api/media-session" ? 24_576 : undefined);
    if ((desktop && ["/api/pair", "/api/claim"].includes(path)) || (!desktop && path === "/api/approve")) {
      reply(res, 200, desktopPair(req, path, data));
      return;
    }
    if (desktop && path === "/api/session") {
      const account = readSession(req, true);
      reply(res, 200, publicProfile(account));
      return;
    }
    if (desktop && path === "/api/resume") {
      throttle(`desktop-resume:${networkKey(req)}`, 15);
      const account = await restoreFirebaseAccount(data.refresh);
      reply(res, 200, issueDesktopSession(account, null, true));
      return;
    }
    if (path === "/api/register" || path === "/api/login" || path === "/api/reset")
      fail(403, "O acesso ao Brisa Play exige uma conta Google.");
    if (firebaseEnabled && path === "/api/google") {
      await hostedAuth(req, res, path, data);
      return;
    }
    const account = readSession(req, desktop);
    if (!account) fail(401, "Entre na sua conta para continuar.");
    if (path === "/api/media-session") {
      let target;
      try { target = new URL(data.url); } catch { fail(400, "Endereço da fonte inválido."); }
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password
          || target.port && target.port !== (target.protocol === "https:" ? "443" : "80")) {
        fail(400, "Endereço da fonte não permitido.");
      }
      const headers = mediaRequestHeaders(data.headers);
      const now = Date.now();
      for (const [id, ticket] of mediaRelayTickets) if (ticket.expires <= now) mediaRelayTickets.delete(id);
      const owned = [...mediaRelayTickets.values()].filter(ticket => ticket.account === account.digest);
      if (owned.length >= 32 || mediaRelayTickets.size >= 4096) fail(429, "Limite temporário de fontes atingido. Tente novamente.");
      const id = token(24);
      mediaRelayTickets.set(id, { account: account.digest, origin: target.origin, url: target.href,
        hls: data.hls === true, headers, expires: now + 4 * 60 * 60_000 });
      reply(res, 200, { ticket: id, expiresIn: 4 * 60 * 60 });
      return;
    }
    if (path === "/api/friends") {
      reply(res, 200, await friendsRequest(account, data));
      return;
    }
    if (path === "/api/library") {
      reply(res, 200, await libraryRequest(account, data));
      return;
    }
    if (path === "/api/profile") {
      reply(res, 200, await changeProfile(account, data));
      return;
    }
    if (path === "/api/logout") {
      revoke(account);
      reply(res, 200, { ok: true }, desktop ? {} : { "Set-Cookie": jar("") + "; Max-Age=0" });
      return;
    }
    if (path === "/api/create" || path === "/api/join") {
      throttle(`rooms:${account.digest}`, 12);
      const creating = path === "/api/create";
      if (creating && rooms.size >= roomLimit) fail(409, "Limite de salas atingido. Tente mais tarde.");
      if (!creating && data.friend != null) {
        const invite = activeInvitation(data.friend, Date.now());
        if (!invite || invite.id !== data.invitation || invite.to !== account.accountId || data.accountId !== account.accountId)
          fail(404, "Convite indisponível ou expirado.");
        data.code = invite.code;
      }
      const code = creating ? token(12) : typeof data.code === "string" ? data.code.trim().toLowerCase() : "";
      const room = creating ? { code, creator: account.id, members: new Map(), messages: [], signals: [], playback: null, cursor: 0 } : rooms.get(code);
      if (!room) fail(404, "Convite inválido ou sala encerrada.");
      prune(room, Date.now());
      addMember(room, account, data.alias);
      if (creating && data.playback != null) {
        updatePlayback(room, { ...data.playback, action: "share" }, room.members.get(account.digest));
      }
      for (const other of rooms.values()) if (other !== room) other.members.delete(account.digest);
      rooms.set(code, room);
      if (!creating && data.friend != null) invitations.delete(data.friend);
      reply(res, 200, snapshot(room, room.members.get(account.digest), 0));
      return;
    }
    const match = /^\/api\/r\/([0-9a-f]{24})\/([a-z]+)$/u.exec(path);
    if (!match) fail(404, "Recurso indisponível.");
    reply(res, 200, roomAction(match[1], match[2], account, data));
  } catch (error) {
    if (!(error instanceof Problem || error instanceof IdentityError)) {
      console.error("Erro interno do serviço:", JSON.stringify({
        method: req.method,
        route: typeof req.url === "string" ? req.url.split("?")[0] : "",
        status: error.status ?? 500,
        name: error.name,
        stack: typeof error.stack === "string" ? error.stack.split("\n").slice(0, 6).join("\n") : "",
      }));
    }
    if (!res.headersSent && !res.destroyed) {
      reply(res, error.status ?? 500, { error: error.status ? error.message : "Serviço indisponível." });
    }
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [key, account] of sessions) if (account.expires < now) sessions.delete(key);
  for (const id of invitations.keys()) activeInvitation(id, now);
  for (const [key, pair] of desktopPairs) if (pair.expires < now) desktopPairs.delete(key);
  for (const [key, expires] of challenges) if (expires < now) challenges.delete(key);
  for (const [key, limit] of throttles) if (limit.until < now) throttles.delete(key);
  for (const [key, room] of rooms) {
    prune(room, now);
    if (!room.members.size && now - room.seen > 20 * 60_000) rooms.delete(key);
  }
}, 30_000).unref();
server.maxConnections = 300;
const bind = process.env.RENDER_EXTERNAL_URL ? "0.0.0.0" : "127.0.0.1";
server.listen(port, bind, () => console.log(`Brisa Play escutando em ${bind}:${port}`));
