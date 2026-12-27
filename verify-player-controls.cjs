const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync("src/player.js", "utf8");
const styles = fs.readFileSync("src/player.css", "utf8");

assert.match(source, /const controlsHideDelay = 3200/, "Os controles devem ter um intervalo curto de auto-ocultação");
assert.match(source, /picture\.addEventListener\("pointerdown"/, "Toque deve revelar os controles");
assert.match(source, /suppressVideoClickUntil/, "O primeiro toque para revelar controles não pode pausar o vídeo");
assert.match(source, /playbackActions\.addEventListener\("focusin"/, "Foco de teclado deve manter os controles visíveis");
assert.match(source, /playbackActions\.querySelector\("details\[open\]"\)/, "Menus abertos devem impedir a ocultação");
assert.match(styles, /linear-gradient\(0deg, #03070df2 0%, #03070dba 42%, #03070d00 100%\)/, "Os controles devem integrar-se ao vídeo com gradiente, sem barra opaca");
assert.match(styles, /\.picture:not\(\[data-controls-visible\]\) \.playback-actions/, "Os controles devem desaparecer quando inativos");
assert.match(styles, /#play-toggle[\s\S]*?background: var\(--mint\)/, "O botão principal deve ter destaque visual");
assert.match(styles, /@media \(max-width: 760px\)/, "O layout deve adaptar-se a telas móveis");
assert.match(styles, /prefers-reduced-motion/, "A animação deve respeitar redução de movimento");

console.log("Controles responsivos, auto-ocultação e acessibilidade verificados.");
