"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("src/player.js", "utf8");
const converter = fs.readFileSync("src/player_convert.rs", "utf8");
const transport = fs.readFileSync("src/player_transport.rs", "utf8");
const relay = fs.readFileSync("src/tv_relay.rs", "utf8");
assert.match(source, /async function verifyAddonChoice\(choice, signal\)/);
assert.match(source, /async function verifyAddonChoices\(choices, signal\)/);
assert.match(source, /Math\.min\(8, candidates\.length\)/, "source checks must run concurrently with a bounded worker pool");
assert.match(source, /await Promise\.all\(workers\)/);
assert.match(source, /nativeHlsProbeQueue/, "desktop HLS probes must serialize the single native bridge origin");
assert.match(source, /loader: nativeHlsLoader\(media\.url, media\.proxyHeaders\)/,
  "desktop HLS verification must use the same native transport as real playback");
assert.match(source, /probe\.videoWidth > 0 && probe\.videoHeight > 0/, "a verified source must expose decoded video dimensions");
assert.match(source, /choice\.audioOnly = result\.status === "audio-only"/);
assert.match(source, /choice\.sourceMeta\?\.audioOnlyHint && probe\.readyState >= 2/, "duration alone must not classify a video as audio-only");
assert.match(source, /providerList, sourceMeta/, "every source must retain its originating addon metadata");
assert.match(source, /addon-source-group/, "sources must be grouped by originating addon");
assert.match(source, /parâmetros ocultados/, "diagnostics must redact signed URL query parameters");
assert.doesNotMatch(source, /rank !== null && !choice\.audioOnly/, "MIME hints must not discard candidates before actual playback");
assert.match(source, /state\.videoFrameCheck = setTimeout/, "automatic VOD candidates must be checked for decoded video frames");
assert.match(source, /A fonte iniciou somente áudio/, "confirmed audio-only playback must fail over to the next candidate");
assert.match(source, /Number\(b\.probeStatus === "verified"\) - Number\(a\.probeStatus === "verified"\)/,
  "confirmed sources must be preferred over unverified fallbacks");

const start = source.indexOf("function addonStreamRank(media, hint, detected) {");
const end = source.indexOf("\n\nconst addonEpisodes", start);
assert.ok(start >= 0 && end > start, "addonStreamRank must remain a standalone function");
const rankSource = source.slice(start, end);
const context = { URL, video: { canPlayType: () => "probably" }, globalThis: {
  Hls: { isSupported: () => true }, MediaSource: function MediaSource() {},
  ManagedMediaSource: function ManagedMediaSource() {},
} };
const rank = vm.runInNewContext("(" + rankSource + ")", context);
const media = { url: "https://cdn.example/video.mp4" };
const verified1080 = rank(media, "H.264 MP4", { height: 1080 });
const verified720 = rank(media, "H.264 MP4", { height: 720 });
assert.ok(verified1080 > verified720, "actual decoded resolution must affect source ranking");
assert.equal(rank(media, "H.264 MP4", "mp4") > 0, true, "existing format-based TV ranking must remain supported");

assert.match(converter, /-movflags", "\+faststart"/, "TV-ready MP4 output must place its index at the beginning");
assert.match(converter, /fn mp4_output_is_faststart_for_network_playback\(\)/);
assert.match(converter, /fn prepare_remote\(/, "remote conversion must use the native bounded downloader");
assert.match(converter, /protocol_whitelist/, "FFmpeg must not be allowed to fetch arbitrary network resources");
assert.match(transport, /Message::Convertremote/, "remote conversion must be exposed only through the native transport bridge");
assert.match(transport, /convert::Job::prepared/, "the converted MP4 must be passed to the existing TV relay");
assert.match(relay, /pub fn download_for_conversion\(/);
assert.match(relay, /pub fn from_reader\(/, "converted output must be reusable by the LAN TV relay");
assert.match(source, /brisaTransport: "convertremote"/);
assert.match(source, /id="tv-convert"|get\("tv-convert"\)/);


assert.match(source, /const limit = entry\.mode === "vod" \? 9000 : ADDON_PROVIDER_TIMEOUT/);
assert.match(source, /status: "timeout", message: "O teste excedeu 6,5 segundos/);
assert.match(source, /function addonProbeDiagnostic\(error/);
assert.match(source, /playlist-error/);
assert.match(source, /HTTP informado pelo player/);
assert.match(source, /\.sort\(\(a, b\) => b\.rank - a\.rank\)\.slice\(0, 8\)/);
assert.match(source, /identityStatus !== "mismatch"/);
assert.match(source, /identityText/);
const identityStart = source.indexOf("function addonIdentityTokens(value) {");
const identityEnd = source.indexOf("\n\nasync function verifyAddonChoice", identityStart);
assert.ok(identityStart >= 0 && identityEnd > identityStart, "episode identity checks must be standalone");
const identityCode = source.slice(identityStart, identityEnd);
const identity = vm.runInNewContext("(() => { " + identityCode + "; return addonChoiceIdentity; })()", {
  searchKey: value => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(),
  addonText: value => String(value ?? ""),
});
assert.equal(identity({identityText:"Chocolate com Pimenta S01E01 1080p"}, {title:"Chocolate com Pimenta · T1 · Episódio 1",episodeContext:{}}), "match");
assert.equal(identity({identityText:"Dorama: The Glory 1080p"}, {title:"Chocolate com Pimenta · T1 · Episódio 1",episodeContext:{}}), "mismatch");
assert.equal(identity({identityText:"1080p WEB-DL H264"}, {title:"Chocolate com Pimenta · T1 · Episódio 1",episodeContext:{}}), "unknown");

console.log("Verificação paralela, identidade do episódio, latência, qualidade e MP4 para TV: OK");
