"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("./src/player.js"), "utf8").replaceAll("\r\n", "\n");
function extract(name) {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}
const noop = () => {};
const env = vm.createContext({ clearTimeout, clearStall: noop, cancelNextEpisode: noop, skipIntro: {},
  tvRequest: null, recordVideoResult: noop, video: { pause: noop }, addonStreamRequest: {}, viewing: new Map(),
  markWatched: assert.fail, scheduleNextEpisode: assert.fail, loading: noop, status: assert.fail });
vm.runInContext(["incompleteAddonVideo", "rejectIncompleteVideo", "rememberPosition", "fail"].map(extract).join("\n"), env);
const movie = {mode:"vod", mediaInfo:{addon:{type:"movie"},runtime:"100 min"}};
const episode = {mode:"vod", mediaInfo:{episodeContext:{episode:{runtime:24}},runtime:"90 min"}};
const bad = env.incompleteAddonVideo;
assert.equal(bad(movie, 5), true);
assert.equal(bad(movie, 1800), true);
assert.equal(bad(movie, 5700), false);
assert.equal(bad(episode, 600), true);
assert.equal(bad(episode, 1430), false);
for (const duration of [NaN, Infinity, 0]) assert.equal(bad(movie, duration), false);
for (const flags of [{audio:true},{local:true},{mode:"live"},{mediaInfo:null}]) assert.equal(bad({...movie,...flags},5),false);
const special = {mode:"vod",mediaInfo:{runtime:"90 min",episodeContext:{episode:{season:0}}}};
assert.equal(bad(special, 180), false);
assert.equal(bad(special, 5), true);
const binding = source.slice(source.indexOf("media.rejectSource ="),source.indexOf("choice.button = button;",source.indexOf("media.rejectSource =")));
const bind = vm.runInContext("(media, choice, request, button, automatic) => {" + binding + "}",env);
const events = {};
env.on = (name, fn) => {events[name] = fn;};
for (const name of ["loadedmetadata","ended","timeupdate"]) {
  const index = source.indexOf('  on("' + name + '", () => {');
  vm.runInContext(source.slice(index,source.indexOf("\n  });",index)+6), env);
}
for (const manual of [true,false]) for (const event of Object.values(events)) {
  const entry = {...episode};
  const choice = {media:entry}, other = {}, button = {setAttribute:noop};
  const choices = [choice, {rejected:true}, other];
  bind(entry,choice,env.addonStreamRequest,button,choices);
  const state = env.state = env.session = {entry, historyKey:"test", position:734,
    automaticSources:manual ? null : {request:env.addonStreamRequest, choices, index:0}};
  Object.assign(env.video,{duration:5,currentTime:5,ended:true});
  const saved = {position:734};
  env.viewing.set("test",saved);
  env.rememberPosition(state,true);
  let count = 0;
  env.playAddonSource = (next, queue, position) => {
    assert.equal(next, other);
    assert.equal(position,734);
    env.rememberPosition(state,true);
    count++;
  };
  event();
  assert.equal(count,1);
  assert.equal(button.hidden,true);
  assert.equal(env.viewing.get("test"),saved);
}
console.log("Duration and source fallback checks passed.");
