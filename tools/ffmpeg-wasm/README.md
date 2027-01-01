# Brisa MPEG-4 Part 2 WebAssembly decoder build

This is a build prerequisite, not a playback implementation. Do not enable the decoder in the player until the browser-side demux/decode/render path is integrated and tested.

## Why libav.js

The existing desktop FFmpeg conversion path downloads the complete source before converting. That is unsuitable for a 747 MB episode and does not help the browser/PWA player.

libav.js exposes FFmpeg demuxing and decoding APIs to JavaScript/WebAssembly. Its block-reader device can request byte ranges, the I/O primitive needed for MP4 seeking without buffering the complete file.

Upstream documentation:
- https://github.com/Yahweasel/libav.js
- https://github.com/Yahweasel/libav.js/blob/master/docs/CONFIG.md
- https://github.com/Yahweasel/libav.js/blob/master/docs/IO.md

## Included FFmpeg features

- MOV/MP4 demuxer
- MPEG-4 Part 2 (mpeg4) decoder
- MPEG-4 video parser
- AAC decoder and parser
- swscale for pixel-format conversion

No encoder, x264, GPL component, --enable-gpl, or --enable-nonfree option is requested.

**Patent note:** LGPL compliance and codec patent permissions are separate questions. MPEG-4 Part 2/AAC may be subject to patent licensing obligations in some jurisdictions and use cases. Review distribution requirements before shipping a decoder to users.

## Build on Windows with WSL2

The build uses upstream libav.js and Emscripten. Native Windows FFmpeg/ffprobe is not a substitute for Emscripten.

1. Install WSL2 with Ubuntu if it is not already available.
2. Install Git, Node.js, make, and the Emscripten SDK inside Ubuntu.
3. Activate Emscripten in each Ubuntu shell with: `source ~/emsdk/emsdk_env.sh`.
4. From the Brisa repository in WSL, run: `bash tools/ffmpeg-wasm/build.sh`.

The script clones or updates libav.js under `.build/libav.js`, creates the `brisa-mpeg4part2` configuration, builds it, and copies matching output artifacts into `src/vendor/mpeg4-decoder/`.

If emsdk is installed elsewhere, change the source path above. Keep the Emscripten version and libav.js commit recorded with the generated build when it is validated.

## Validation gate

Do not add generated WASM to a release or enable it in the player yet. Before that:

1. Confirm the build output contains the expected MOV demuxer, MPEG-4 video decoder/parser, and AAC decoder/parser.
2. Confirm the build's `sources/` and license notices are preserved with the binaries.
3. Integrate the block-reader callback with HTTP Range requests, bounded caching, cancellation, and seek.
4. Decode frames off the UI thread and render with timestamp-based audio/video synchronization.
5. Verify native H.264 playback, rooms, PiP, seeking, subtitles, and desktop transport remain unchanged when the fallback is not selected.

The current script deliberately does not modify the player or service worker. This keeps the existing playback path untouched while the decoder build is validated.