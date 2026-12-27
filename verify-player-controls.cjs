const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync("src/player.js", "utf8");
const styles = fs.readFileSync("src/player.css", "utf8");
const markup = fs.readFileSync("src/player.html", "utf8");

assert.match(source, /const controlsHideDelay = 3200/, "Os controles devem ter um intervalo curto de auto-ocultação");
assert.match(source, /picture\.addEventListener\("pointerdown"/, "Toque deve revelar os controles");
assert.match(source, /picture\.addEventListener\("click", event =>[\s\S]*?event\.target\.closest\("\.playback-actions, \.player-close-button"\)/, "Toques na área livre do player alternam os controles sem interferir nos botões");
assert.match(source, /playbackActions\.addEventListener\("focusin"/, "Foco de teclado deve manter os controles visíveis");
assert.match(source, /playbackActions\.querySelector\("details\[open\]"\)/, "Menus abertos devem impedir a ocultação");
assert.match(styles, /linear-gradient\(0deg, #03070df2 0%, #03070dba 42%, #03070d00 100%\)/, "Os controles devem integrar-se ao vídeo com gradiente, sem barra opaca");
assert.match(styles, /\.picture:not\(\[data-controls-visible\]\) \.playback-actions/, "Os controles devem desaparecer quando inativos");
assert.match(styles, /#play-toggle[\s\S]*?background: var\(--mint\)/, "O botão principal deve ter destaque visual");
assert.match(styles, /@media \(max-width: 760px\)/, "O layout deve adaptar-se a telas móveis");
assert.match(styles, /prefers-reduced-motion/, "A animação deve respeitar redução de movimento");


assert.match(source, /showPlaybackControls\(\);\s*\}\);\s*picture\.addEventListener\("pointerdown"/, "Movimento do mouse no vídeo deve revelar os controles");
assert.match(source, /orientation\.lock\("landscape"\)/, "Tela cheia móvel deve solicitar orientação paisagem");
assert.match(source, /orientation\?\.unlock\?\./, "A orientação deve ser liberada ao sair da tela cheia");
assert.match(styles, /justify-content: space-between/, "Os três blocos devem distribuir-se com espaço entre eles");
assert.match(markup, /class="media-actions"[\s\S]*class="media-center-actions"[\s\S]*id="fullscreen"/, "Os controles devem estar divididos em três blocos");
assert.doesNotMatch(styles, /\.picture:not\(\[data-controls-visible\]\):hover \.playback-actions/, "Hover não deve manter controles permanentemente visíveis");
console.log("Controles responsivos, auto-ocultação, orientação e layout verificados.");


assert.match(markup, /class="media-center-transport"[\s\S]*id="skip-back"[\s\S]*id="play-toggle"[\s\S]*id="skip-forward"/, "Play e saltos devem formar um grupo central independente");
assert.match(styles, /\.media-center-transport[\s\S]*?top: 50%[\s\S]*?left: 50%/, "O grupo de reprodução deve ficar centralizado no celular");
assert.match(styles, /#play-toggle[\s\S]*?width: 70px/, "O play central deve ter alvo de toque ampliado no celular");
assert.match(styles, /@media \(max-width: 760px\)[\s\S]*?pointer-events: none/, "A camada móvel deve deixar toques fora dos controles chegarem ao vídeo");

assert.match(styles, /\.media-actions\s*\{[\s\S]*?position: static[\s\S]*?width: 0[\s\S]*?height: 0/, "O grupo central deve usar a área do vídeo como referência, não o botão de volume");


assert.match(source, /function hasKeyboardPlaybackFocus\(\)[\s\S]*?querySelector\(\":focus-visible\"\)/, "Somente foco visível de teclado deve impedir a auto-ocultação");
assert.doesNotMatch(source, /playbackActions\.contains\(document\.activeElement\)/, "Foco de clique/toque não deve bloquear a auto-ocultação");
assert.match(source, /focusin\", \(\) => showPlaybackControls\(\{ schedule: true \}\)/, "Após foco por ponteiro, o temporizador de ocultação deve continuar ativo");
assert.match(styles, /:has\(:focus-visible\)/, "A camada visual deve respeitar foco de teclado, não foco residual de toque");


assert.ok(source.includes("function shouldUseAppFullscreen()"), "PWA fullscreen mode is gated to installed mobile apps");
assert.ok(source.includes('classList.toggle("app-fullscreen", enabled)'), "PWA uses CSS fullscreen");
assert.ok(source.includes('event.target.closest(".playback-actions, .player-close-button")'), "Taps on controls do not toggle the overlay");
assert.ok(source.includes('if (window.matchMedia("(pointer: coarse)").matches) return;'), "Touch video clicks never toggle playback");
assert.ok(source.includes('event.detail === 0'), "Keyboard activation does not toggle the touch overlay");
assert.ok(source.includes('if (picture.hasAttribute("data-controls-visible")) picture.removeAttribute("data-controls-visible")'), "Tap toggles visible controls off");
assert.ok(styles.includes(".app-fullscreen"), "CSS fullscreen styles are present");
assert.ok(source.includes('orientation.lock("landscape")'), "Mobile fullscreen requests landscape orientation when supported");
assert.ok(!styles.includes("app-landscape-fallback"), "No simulated CSS rotation is applied when orientation lock is unavailable");
assert.ok(styles.includes(".picture:has(.playback-actions :focus-visible) > .player-close-button"), "Close button follows keyboard focus only");
assert.ok(!styles.includes(".picture:has(.playback-actions:focus-within) > .player-close-button"), "Pointer focus does not pin close button");

assert.ok(source.includes('stopButton.matches(":focus-visible")'), "Foco residual de toque no X não pode bloquear a auto-ocultação");
