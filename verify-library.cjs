const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const js = fs.readFileSync(__dirname + "/src/player.js", "utf8").replace(/\r/g, "");
function block(a,b) {
  const start = js.indexOf(a), end = js.indexOf(b,start);
  assert.ok(start >= 0 && end > start, a);
  return js.slice(start,end);
}
const sources = new Map(), playlists = new Map(), hits = [];
const context = vm.createContext({
  sources, playlists, URL, AbortController, SOURCE_LIMIT:20000, LIST_BATCH_SIZE:84,
  listLimit:84, loadTicket:0, libraryView:"catalog", pageKind:"movie", activeImport:null,
  document:{createElement:()=>({
    children:[],append(...items){this.children.push(...items)},
    get childElementCount(){return this.children.length},
    clientWidth:500,scrollWidth:3000,scrollLeft:2300,
    setAttribute(){},addEventListener(){},
  })},
  makeCard:entry=>entry,makeButton:()=>({setAttribute(){},addEventListener(){}}),
  shelfObserver:{observe(){}},
  moreItems:{}, renderList(){}, feedback(){}, makeSource:value=>new URL(value),
  addonTitle:item=>item.name, addonDetails:()=>({}), addonDiagnostic(){},
  async loadAddonJson(url) {
    hits.push(url.pathname);
    if(url.pathname.includes("/broken")) throw Error("offline");
    const id = url.pathname.includes("/soap") ? "soap" : url.pathname.includes("/skip=3") ? "b" : "a";
    const item = {id, name:id};
    return {metas:id==="a" ? [item,item,{}] : [item]};
  },
});
vm.runInContext([
  block("function makeShelf(", "const shelfObserver ="),
  block("function isNovel(", "function updateNavigation("),
  block("function searchKey(", "function addonQuery("),
  block("function isSeriesType(", "function addonResourceType("),
  block("function addonId(", "function addonDiagnostic("),
  block("async function loadAddonCatalog(", "\n}\n")+"\n}",
  block("const libraryPages =", "function nextAddonPage("),
].join("\n"),context);

(async()=>{
  const shelf=context.makeShelf("Filmes",Array.from({length:105},(_,i)=>i),true,null,null,true);
  const track=shelf.children[1];
  assert.equal(track.childElementCount,24);
  for(let i=0;i<4;i++)track.updateControls();
  assert.equal(track.childElementCount,105);
  assert.equal(track.children[104],104);
  const {videoCategory,collectionForPage,nextLibraryPage,loadLibraryPages} = context;
  for (const [group,title,kind] of [["Filmes","A","movie"],["Séries","B","series"],["","C S02E03","series"],["Novelas","D","novels"]]) {
    const item = {key:title,mode:"vod",group,title};
    assert.equal(videoCategory(item),kind);
    sources.set(title,item);
  }
  assert.equal(collectionForPage().length,1);
  const list = {key:"x",url:"https://fixture.invalid/manifest.json",mode:"all",loaded:true,
    addon:{catalogs:[
      {type:"movie",id:"search",requiresSearch:true},
      {type:"movie",id:"broken"},
      {type:"movie",id:"new",paged:true},
      {type:"series",id:"soap",title:"Novelas"},
    ],index:0,query:"test",catalogUrl:new URL("https://fixture.invalid/manifest.json")}};
  playlists.set("off",{disabled:true,mode:"all"});
  playlists.set("x",list);
  await loadLibraryPages();
  assert.equal(hits.length,1);
  assert.equal(nextLibraryPage().index,2);
  await loadLibraryPages();
  assert.equal(hits.length,3);
  assert.match(hits[2],/skip=3/);
  assert.equal(collectionForPage().length,3);
  assert.equal(list.addon.query,"test");
  assert.equal(list.addon.index,0);
  context.pageKind="novels";
  await loadLibraryPages();
  assert.equal(collectionForPage().length,2);
  assert.equal(nextLibraryPage(),null);
  context.pageKind="home";
  await loadLibraryPages();
  assert.match(hits[4],/skip=4/);
  assert.equal(nextLibraryPage().index,1);
  assert.equal(collectionForPage().length,7);
  context.pageKind="saved";
  assert.equal(nextLibraryPage(),null);
  console.log("Library navigation, categories, bounded paging and failure recovery passed.");
})().catch(error=>{console.error(error);process.exitCode=1});
