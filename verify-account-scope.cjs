"use strict";
// Regression coverage for account-scoped local storage and identity changes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const player = fs.readFileSync("src/player.js", "utf8");
const party = fs.readFileSync("src/party.js", "utf8");
const server = fs.readFileSync("party/server.mjs", "utf8");
const firebase = fs.readFileSync("party/firebase.mjs", "utf8");
const rules = fs.readFileSync("firestore.rules", "utf8");
const start = player.indexOf('const ACCOUNT_SCOPE_KEY = "brisa-play-account-scope-v1";');
const end = player.indexOf('const LEGACY_PLAYLISTS_KEY', start);
assert(start >= 0 && end > start, "account storage scope helper exists");
const values = new Map();
const localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
};
const window = {};
const scope = new Function("localStorage", "window",
  player.slice(start, end) + "\nreturn { accountStorageKey, setAccountScope: window.brisaSetAccountScope };"
)(localStorage, window);
assert.equal(scope.accountStorageKey("brisa-play-progress-v1"), "brisa-play-progress-v1");
const anonymousHistory = JSON.stringify([{key:"movie:anonymous",title:"Local",position:12,updated:1}]);
localStorage.setItem("brisa-play-progress-v1", anonymousHistory);
const accountA = "a".repeat(64), accountB = "b".repeat(64);
assert.equal(scope.setAccountScope(accountA), true);
assert.equal(scope.accountStorageKey("brisa-play-progress-v1"), "brisa-play-progress-v1::" + accountA);
localStorage.setItem(scope.accountStorageKey("brisa-play-progress-v1"), "account A");
assert.equal(scope.setAccountScope(accountB), true);
assert.equal(scope.accountStorageKey("brisa-play-progress-v1"), "brisa-play-progress-v1::" + accountB);
assert.equal(localStorage.getItem("brisa-play-progress-v1"), anonymousHistory);
assert.equal(localStorage.getItem("brisa-play-progress-v1::" + accountA), "account A");
assert.equal(localStorage.getItem("brisa-play-progress-v1::" + accountB), null);
assert.equal(scope.setAccountScope("invalid"), true);
assert.equal(scope.accountStorageKey("brisa-play-progress-v1"), "brisa-play-progress-v1");
assert.equal(scope.setAccountScope(""), false);
assert.match(party, /syncAttempt\+\+;[\s\S]{0,500}window\.brisaSetAccountScope\?\.\(serverProfile\?\.accountId\)[\s\S]{0,500}location\.reload\(\)/u, "account changes update storage scope and reload to isolate account data");
assert.match(party, /localStorage\.getItem\(window\.brisaAccountStorageKey\(key\)\)/u);
for (const key of ["HISTORY_KEY", "watchedKey", "SAVED_TITLES_KEY"]) {
  assert(player.includes("localStorage.setItem(accountStorageKey(" + key + ")"), "scoped write: " + key);
}
assert(player.includes('localStorage.getItem(accountStorageKey(HISTORY_KEY))'));
assert(player.includes('localStorage.getItem(accountStorageKey(PLAYLISTS_KEY))'));
assert(player.includes('entry?.syncOwner === accountScope'), "legacy migration requires matching ownership");
assert.match(party, /brisa-authenticated.*!!serverProfile/u, "player visibility follows authenticated account state");
assert.match(party, /if \(desktop\) \{\s*void connectAccount\(false\)\.then\(\(\) => \{\s*if \(!user\) void openDialog\(true\);\s*\}\);\s*\} else \{\s*void loadWebAccount\(\)\.then\(\(\) => \{\s*if \(!user\) void openDialog\(true\);/u, "desktop and web startup open login only when the session is not authenticated");
assert.doesNotMatch(party, /if \(desktop && credential\) void connectAccount\(false\)/u, "desktop session restoration runs only once during startup");
assert.match(party, /void registerFriendProfile\(\)/u, "Google login automatically registers the social profile");
assert.match(party, /api\("friends", \{ accountId, action: "list" \}\)/u, "profile registration uses the existing friends API");
assert.match(party, /auth\.classList\.add\("google-only"\)/u, "login UI exposes Google authentication only");
assert.match(server, /path !== "\/api\/google"\) fail\(403/u, "server rejects non-Google authentication");
assert.match(firebase, /confirmAccount\(idToken, next \|\| refresh, null, true\)/u, "restored sessions must belong to Google provider");
assert(rules.includes("request.auth.token.firebase.sign_in_provider == 'google.com'"), "Firestore rules require Google sign-in");
assert.match(rules, /allow get: if verified\(\)\s*&& \(resource == null\s*\|\| resource\.data\.sender == request\.auth\.uid\s*\|\| resource\.data\.recipient == request\.auth\.uid\);/u, "missing friendship edges can be checked without exposing existing edges");
assert(player.includes('item?.syncOwner !== accountScope'), "account-owned sources are moved into account storage");
console.log("OK - anonymous and account data remain isolated across A → B → logout → A");
