const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync("src/player.js", "utf8");

function section(start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, "Trecho inicial ausente: " + start);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, "Trecho final ausente: " + end);
  return source.slice(from, to);
}

const details = section("function openInfo(entry, resumeItem)", "// Arrow navigation stays scoped");
assert.doesNotMatch(details, /\bselectEntry\b/, "A ficha não pode referenciar selectEntry fora do escopo de makeCard");
assert.match(details, /void openAddonEntry\(entry, true, resumeItem\)/, "A ficha deve preservar o item salvo ao abrir o fluxo do complemento");
assert.match(details, /start\(entry\)/, "A ficha deve iniciar diretamente itens que não vêm de complemento");

const shelf = section('area.append(makeShelf("Continuar assistindo"', "try {\n  const globalSaved");
assert.match(shelf, /openInfo\(addon, item\)/, "A retomada de conteúdo de complemento deve passar o registro salvo à ficha");

const addon = section("async function openAddonEntry(entry, autoplay = true, resumeItem)", "function roomAddonDescriptor()");
assert.match(addon, /resumeItem\?\.position/, "A retomada de filme deve encaminhar a posição salva à resolução da fonte");
assert.match(addon, /renderEpisodes\(seriesEntry, episodes, preferredId, request, autoplay, resumeItem\)/, "A retomada de série deve encaminhar episódio e posição salvos à lista de episódios");

const episodes = section("function renderEpisodes(entry, episodes, preferredId, request", "function introTarget(state)");
assert.match(episodes, /requestedIndex >= 0 \? resumeItem\.position : undefined/, "A reprodução automática deve retomar a posição do episódio selecionado");

console.log("Fluxo de retomada e ação Assistir verificados.");