"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
let now = 1000;
const video = {
  currentTime: 10, readyState: 4, playbackRate: 1, paused: false,
  pause() { this.paused = true; },
  play() { this.paused = false; return Promise.resolve(); },
};
const source = {url: "https://example.org/a.mp4", mode: "vod"};
const session = {entry: source};
const tv = {mirror: true, state: session};
const env = vm.createContext({
  video, session, tvRequest: tv, performance: {now: () => now}, seekRange: () => [0, 120],
  setTimeout, clearTimeout,
});
function load(file, names, indent = "") {
  const script = fs.readFileSync(require.resolve(file), "utf8").replaceAll("\r\n", "\n");
  for (const name of names) {
    const start = script.indexOf("function " + name + "(");
    assert.ok(start >= 0, name);
    vm.runInContext(script.slice(start, script.indexOf("\n" + indent + "}", start) + indent.length + 2), env);
  }
}
load("./src/player.js", ["resetPlaybackSync", "alignPlayback", "tvClock", "followTv", "waitForTv"]);
load("./src/party.js", ["snapshotTime", "isHost", "sourceKey", "sourceIsLocal", "syncRoomClock"], "  ");
const sample = (seconds, paused = false) => ({seconds, paused, moving: !paused, delayMs: 100});
const follow = (seconds, paused) => env.followTv(tv, sample(seconds, paused));
assert.equal(env.tvClock({}, sample(12.25)).target, 12.35);
const clock = {};
env.tvClock(clock, sample(10));
now += 400;
assert.ok(Math.abs(env.tvClock(clock, sample(11)).target - 11.3) < 1e-6);
follow(10);
now += 1200;
follow(10);
now += 1100;
follow(10);
assert.equal(video.paused, true);
now += 350;
follow(11);
assert.equal(video.paused, false);
follow(32, true);
assert.equal(video.currentTime, 32);
assert.equal(video.playbackRate, 1);
assert.equal(video.paused, true);
follow(22, true);
assert.equal(video.currentTime, 22);
env.waitForTv(tv, 60000);
tv.wakeMonitor();
assert.equal(tv.wakeMonitor, null);

env.tvRequest = null;
video.paused = false;
video.currentTime = 20;
const playback = {position: 20, paused: false, updated: 500, revision: 1, source};
const room = env.room = {state: {now: 900, playback}, received: env.snapshotTime(now - 200), accepted: source.url};
env.syncRoomClock();
assert.equal(video.currentTime, 20.5);
now += 300;
env.syncRoomClock();
assert.equal(video.currentTime, 20.5, "avoid repeated seeks while settling");
now += 1200;
video.currentTime = 21.65;
env.syncRoomClock();
env.syncRoomClock();
assert.ok(video.playbackRate > 1 && video.playbackRate <= 1.055);
video.currentTime = 22.03;
env.syncRoomClock();
assert.equal(video.playbackRate, 1);
video.currentTime = 22.4;
env.syncRoomClock();
env.syncRoomClock();
assert.ok(video.playbackRate < 1);
video.readyState = 2;
now += 4000;
env.syncRoomClock();
assert.equal(video.currentTime, 22.4);
assert.equal(video.playbackRate, 1);
video.readyState = 4;
video.seeking = true;
env.syncRoomClock();
assert.equal(video.currentTime, 22.4);
video.seeking = false;
env.syncRoomClock();
assert.equal(video.currentTime, 26);
Object.assign(playback, {paused: true, revision: 2, position: 15});
env.syncRoomClock();
assert.equal(video.currentTime, 15);
room.suspended = true;
playback.position = 19;
now += 2000;
env.syncRoomClock();
assert.equal(video.currentTime, 15);
room.suspended = false;
source.mode = "live";
env.syncRoomClock();
assert.equal(video.currentTime, 15);
// Repeated integer reports, network jitter and a small initial offset should
// converge through rate changes alone, without oscillating around each tick.
env.tvRequest = tv;
source.mode = "vod";
tv.clock = null;
video.currentTime = 40.1;
video.paused = false;
let reference = 40.55;
for (let i = 0; i < 50; i++) {
  const step = [350, 370, 390, 410][i % 4];
  reference += step / 1000;
  video.currentTime += video.playbackRate * step / 1000;
  now += step;
  const before = video.currentTime;
  const delayMs = i % 2 ? 80 : 110;
  env.followTv(tv, {...sample(Math.floor(reference - delayMs / 1000)), delayMs});
  assert.equal(video.currentTime, before, "no hard seek on a small persistent offset");
  assert.ok(Math.abs(video.playbackRate - 1) <= .056);
}
assert.ok(Math.abs(reference - video.currentTime) < .3);
// A room guest with a TV uses the locally resolved add-on, synchronizing
// playback without passing the remote media URL to another participant.
const addon = {kind: "addon", providerId: "test-provider", type: "series",
  id: "series-1", episodeId: "episode-2", mode: "vod"};
const addonKey = env.sourceKey(addon);
const controls = [];
const tvState = {remote: true, receiver: true, paused: false, position: 10};
env.brisaRoomMedia = {
  state: () => tvState,
  matches: candidate => env.sourceKey(candidate) === addonKey,
  control: (action, position) => { controls.push([action, position]); return Promise.resolve(); },
};
env.tvRequest = {playing: true};
env.room = {
  state: {host: "host", self: "guest", now: 500,
    playback: {source: addon, position: 30, paused: true, updated: 500, revision: 1}},
  received: now, accepted: addonKey,
};
env.syncRoomClock();
assert.deepEqual(controls, [["pause", undefined], ["seek", 30]]);
controls.length = 0;
tvState.paused = true;
tvState.position = 30;
env.syncRoomClock();
assert.deepEqual(controls, [], "avoid redundant TV commands");
env.room.accepted = "different-source";
env.syncRoomClock();
assert.deepEqual(controls, [], "never control a TV with an unaccepted source");

// A host's TV acts as the room clock while the host is casting.
const updates = [];
env.room.accepted = addonKey;
env.room.state.self = "host";
env.currentShare = () => ({source: addon, position: tvState.position, paused: tvState.paused});
env.changePlayback = update => { updates.push(update); return Promise.resolve(); };
env.syncRoomClock();
assert.equal(updates.length, 1);
assert.equal(updates[0].action, "sync");
assert.equal(updates[0].source, addonKey);
assert.equal(updates[0].position, 30);
assert.equal(updates[0].paused, true);

console.log("DLNA and room clock checks passed");
