"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
function snippet(file, start, end) {
  const text = fs.readFileSync(file, "utf8");
  const a = text.indexOf(start), b = text.indexOf(end, a);
  assert(a >= 0 && b > a, start);
  return text.slice(a,b);
}
const cipher = new Function(snippet("src/party.js","async function libraryCipher","const syncDetails") +
  "return libraryCipher")();
const playlists = new Map(), noop = () => {};
let writable = true;
const {merge, snapshot} = new Function("playlists","savePlaylists","renderList","updatePlaylistOptions","addonHub", [
  'const PLAYLIST_LIMIT = 24, location = { origin: "https://brisa.invalid" };',
  snippet("src/player.js","function makeSource(", "function iconLabel("),
  snippet("src/player.js","function isAddonManifest(", "const HISTORY_KEY"),
  snippet("src/player.js","function addonId(", "function addonType("),
  snippet("src/player.js","function librarySource(","function saveLibraryView("),
  "return {merge:mergeLibrary,snapshot:librarySnapshot};"
].join("\n"))(playlists, () => writable, noop, noop, {refresh:noop});
const request = new Function("process","firebaseEnabled","sessions","restoreFirebaseAccount","fetch",
  'function throttle() {} function fail(status, message){throw Object.assign(Error(message), {status})}\n'
  + snippet("party/server.mjs","async function libraryRequest(","function issueSession(") + "return libraryRequest;");
(async () => {
  const owner = "a".repeat(64), other = "b".repeat(64), password = "test-only-password";
  const list = {title:"Teste",url:"https://example.org/list?key=private",mode:"vod",token:"hidden"};
  playlists.set("vod "+list.url, list);
  playlists.set("file:a", {local:true});
  const addon = {title:"Fonte",url:"https://example.org/manifest.json",mode:"all",disabled:true};
  const first = merge(owner,[addon]);
  assert.equal(first.added,1);
  assert.equal(first.sources.length,2);
  assert(!JSON.stringify(first.sources).includes("hidden"));
  assert.throws(() => merge(owner,[{...addon,url:"https://127.0.0.1/manifest.json"}]));
  assert.throws(() => merge(owner,Array(25).fill(addon)));
  writable = false;
  assert.throws(() => first.apply());
  assert.equal(playlists.size,2);
  assert.throws(() => snapshot(other), /vinculada a outra conta/u);
  assert.equal(snapshot(owner).length,1);
  writable = true;
  first.apply();
  assert.equal(snapshot(other).length,0);
  assert.equal(merge(owner,first.sources).added,0);
  assert.equal(playlists.get("all "+addon.url).disabled,true);
  const payload = await cipher(owner,password,null,first.sources);
  assert.notEqual(await cipher(owner,password,null,first.sources), payload);
  assert(!payload.includes("private"));
  assert.deepEqual(await cipher(owner,password,payload),first.sources.map(x=>JSON.parse(JSON.stringify(x))));
  await assert.rejects(cipher(other,password,payload));
  await assert.rejects(cipher(owner,"incorrect",payload));
  await assert.rejects(cipher(owner,password,payload.slice(0,40)+(payload[40]==="A"?"B":"A")+payload.slice(41)));
  const account = {id:"uid",accountId:owner,email:"user@example.org",digest:"one",expires:Date.now()+60000};
  const calls = [];
  const revision = "2026-01-01T00:00:00Z";
  const api = request({env:{BRISA_FIREBASE_PROJECT_ID:"project-test"}},true,new Map([["one",account]]),
    async()=>({...account,idToken:"dummy"}), async(url,init)=>{
      calls.push({url,init});
      if(init.method==="GET") return {status:404,json:async()=>({error:{status:"NOT_FOUND"}})};
      if(url.searchParams.has("currentDocument.updateTime")) return {status:409,json:async()=>({error:{status:"FAILED_PRECONDITION"}})};
      return {ok:true,json:async()=>({updateTime:revision,...JSON.parse(init.body)})};
    });
  await assert.rejects(api(account,{accountId:other,action:"read"}),{status:403});
  await assert.rejects(api(account,{accountId:owner,action:"save",payload:"",revision:""}),{status:400});
  assert.equal(calls.length,0);
  assert.equal((await api(account,{accountId:owner,action:"read"})).payload,"");
  const data = {action:"save",accountId:owner,payload,revision:""};
  assert.equal((await api(account,data)).payload,payload);
  assert.equal(calls[1].url.searchParams.get("currentDocument.exists"),"false");
  assert(calls[1].url.pathname.endsWith("/brisaLibraries/uid"));
  await assert.rejects(api(account,{...data,revision}),{status:409});
  assert.equal(calls[2].url.searchParams.get("currentDocument.updateTime"),revision);
  console.log("OK - library merge, rollback, encryption, account isolation and conditional writes");
})().catch(error=>{console.error(error);process.exitCode=1;});
