"use strict";
const assert = require("node:assert/strict");
const vm = require("node:vm");
const source = require("node:fs").readFileSync(require.resolve("./src/player.js"), "utf8");
const code = source.slice(source.indexOf("function mediaBase64("), source.indexOf('for (const mode of ["remux",'));
const file = new File([new Uint8Array(524288), "bye"], "file.mkv");
const token = "c".repeat(48);
const route = "http://127.0.0.1:12345/" + token + ".mp4";

async function run(replies, mode, local = true) {
  const events = new AbortController();
  const state = {events, entry:{file, local}, converting:true};
  const messages = [];
  const env = vm.createContext({
    mp4Serial:0, tvSecret:()=>token, File, Uint8Array, btoa,
    chrome:{webview:{postMessage:msg=>messages.push(msg)}},
    fetch:async () => ({json:async () => {
      const reply = replies.shift();
      if (reply === "cancel") events.abort();
      return reply;
    }}),
    status(){}, loading(){}, get:()=>({}), video:{}, refreshPlaybackButtons(){},
    beginPlayback:s=>s.started=true, fail:(s, message)=>{ s.failed=message; s.stopConversion?.(); },
  });
  vm.runInContext(code, env);
  await env.convertLocalFile(state, mode, true);
  return {state, messages, video:env.video};
}

(async () => {
  const chunks = [{offset:0}, {offset:524288}, {running:true}];
  const ok = await run([...chunks, {address:route}], "transcode");
  assert.equal(ok.state.started, true);
  assert.equal(ok.video.src, route);
  assert.equal(ok.messages[0].transcode, true);
  assert.equal("url" in ok.messages[0], false);
  assert.equal("path" in ok.messages[0], false);
  assert.equal(Buffer.from(ok.messages[1].localBytes, "base64").length, 524288);
  assert.equal(Buffer.from(ok.messages[2].localBytes, "base64").toString(), "bye");
  ok.state.events.abort();
  assert.equal(ok.messages.at(-1).brisaTransport, "convertstop");
  const missing = await run([{error:"missing"}], "remux");
  assert.equal(missing.messages[0].transcode, false);
  assert.match(missing.state.failed, /FFmpeg/);
  const cancel = await run([{offset:0}, "cancel"], "remux");
  assert.equal(cancel.messages.at(-1).brisaTransport, "convertstop");
  assert.equal(cancel.messages.length, 3);
  assert.equal((await run([], "transcode", false)).messages.length, 0);
  for (const address of [route.replace("127.0.0.1", "localhost"), route.replace(token, "d".repeat(48))]) {
    const bad = await run([...chunks, {address}], "remux");
    assert.ok(bad.state.failed);
    assert.equal(bad.video.src, undefined);
  }
  console.log("Local conversion, chunking, cancellation, route and missing FFmpeg checks passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
