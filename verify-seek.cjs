"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("./src/player.js"), "utf8").replaceAll("\r\n", "\n");
const functions = ["seekRange", "refreshSeek", "skipBy", "seekFromTimeline"];
const snippets = functions.map(name => {
  const start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf("\n}", start) + 2);
});
const timeRanges = (...ranges) => ({
  length: ranges.length,
  start: index => ranges[index][0],
  end: index => ranges[index][1],
});
const elements = {"shared-controls": {hidden: true}, "current-time": {}, "total-time": {}};
const video = {
  currentTime: 30,
  duration: 1200,
  readyState: 1,
  seekable: timeRanges([0, 40], [45, 80]),
  buffered: timeRanges([25, 50], [70, 90]),
};
const env = vm.createContext({
  video, session: {seekable: false, entry: {mode: "vod"}}, tvRequest: null,
  timeline: {}, seekPosition: {}, skipBack: {}, skipForward: {},
  get: id => elements[id], formatTime: String,
});
vm.runInContext(snippets.join("\n"), env);
const range = () => Array.from(env.seekRange() ?? []);
assert.deepEqual(range(), [25, 40]);
env.refreshSeek();
assert.equal(env.timeline.hidden, false);
assert.equal(env.seekPosition.min, "25");
assert.equal(env.seekPosition.max, "40");
env.skipBy(-10);
assert.equal(video.currentTime, 25);
env.skipBy(60);
assert.equal(video.currentTime, 40);
env.seekPosition.value = "1000";
video.seekable = timeRanges([0, 35]);
video.currentTime = 30;
env.seekFromTimeline();
assert.equal(video.currentTime, 35);
video.currentTime = 60;
assert.deepEqual(range(), []);
env.seekFromTimeline();
env.skipBy(-10);
assert.equal(video.currentTime, 60);
env.refreshSeek();
assert.equal(env.timeline.hidden, true);
assert.equal(env.skipForward.disabled, true);
assert.equal(env.skipBack.disabled, true);
video.seekable = timeRanges();
assert.deepEqual(range(), []);
env.session.seekable = true;
assert.deepEqual(range(), [0, 1200]);
console.log("Seek checks passed");
