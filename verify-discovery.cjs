const fs=require('fs'),assert=require('assert/strict'),{chromium}=require('playwright-core');
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
const p=await b.newPage({viewport:{width:1560,height:840},deviceScaleFactor:1});
const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});p.setDefaultTimeout(4500);

await p.route('**/*',async r=>{
 const u=new URL(r.request().url()),path=u.pathname;
 if(u.hostname==='brisa.invalid'&&/^\/[a-z0-9_-]+\.(js|css|html|json|png)$/.test(path)&&fs.existsSync('src'+path))return r.fulfill({path:'src'+path});

 return r.fulfill({status:404,body:''});
});
await p.goto('https://brisa.invalid/player.html');
await p.waitForSelector('#empty-add');

await p.evaluate(()=>{
 const samples=Array.from({length:100},(_,i)=>({key:String(i),title:'Filme '+i,mode:'vod',group:'Cinema',genres:['Drama'],year:2000+i%24,rating:8.6}));
 addEntries(samples);
 const make=(key,type)=>({key,title:key,mode:'all',url:'https://test.example/'+key+'/manifest.json',loaded:true,addon:{catalogUrl:new URL('https://test.example/'+key+'/manifest.json'),catalogs:[{id:'one',type:'movie',title:'Filmes'},{id:'two',type,title:type==='series'?'Novelas':'Terror'}],index:0,query:''}});
 playlists.set('A',make('A','series'));playlists.set('B',make('B','movie'));
 loadAddonJson=async url=>({metas:[{id:url.pathname.includes('/A/')?'tt1234567':'tt1234568',name:'Teste '+url.pathname}]});
 updatePlaylistOptions('A');navigateLibrary('home');
});
await p.waitForFunction(()=>sources.size===102);
const films = p.locator('.shelf[aria-label="Filmes"]');
await films.locator('.shelf-controls button').first().click();
await p.waitForFunction(()=>document.querySelector('.shelf[aria-label="Filmes"] ul').scrollLeft>0);
await films.locator('.shelf-controls button').last().click();
await p.waitForFunction(()=>document.querySelector('.shelf[aria-label="Filmes"] ul').scrollLeft===0);
await p.locator('[aria-label="Ver tudo em Novelas"]').click();
assert.equal(await p.locator('.shelf-grid li').count(),1);
await p.click('[data-page-link=movie]');
assert.equal(await p.locator('.shelf-grid li').count(),84);
await p.evaluate(()=>scrollTo(0,document.body.scrollHeight));
await p.waitForFunction(()=>document.querySelectorAll('.shelf-grid li').length===101);
await p.click('#toggle-filters');
await p.selectOption('#origin-filter','B');
assert.equal(await p.locator('.shelf-grid li').count(),1);
await p.click('[data-page-link=home]');
await p.locator('[aria-label="Ver tudo em Drama"]').click();
assert.equal(await p.inputValue('#genre'),'drama');
await p.click('#brand-home');await p.click('[data-page-link=explore]');
for(const width of [1440,390]){
 await p.setViewportSize({width,height:820});
 if(process.env.BRISA_SCREENSHOTS) await p.screenshot({path:'../grid'+width+'.png'});
 console.log(width,await p.evaluate(()=>[document.documentElement.scrollWidth,document.querySelector('.catalog-controls').clientHeight]));
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.click('#toggle-filters');
 assert(await p.isVisible('#topic'));
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.click('#toggle-filters');
}
await p.evaluate(()=>{
  let hits=0;
  loadAddonJson=async url=>{
    if(url.pathname.includes('broken')) throw Error('offline');
    if(++hits>3) throw Error('loop');
    return {metas:[{id:'tt789',name:'Fim'}]};
  };
  const b=playlists.get('B');
  b.addon.catalogs.push({id:'broken',type:'movie',title:'Offline'},{id:'valid',type:'movie',title:'Teste',paged:true});
  search.value='Fim';renderList(true);
});
await p.waitForSelector('#more-items:visible');
assert.equal(await p.locator('.shelf-grid li').count(),1);
await p.route('https://cold.example/**',async route=>{
 const path=new URL(route.request().url()).pathname;
 const headers={'access-control-allow-origin':'*'};
 if(path.includes('broken'))return route.fulfill({status:503,headers,body:''});
 const movie=path.includes('/movie/');
 const json=path.endsWith('manifest.json')?
  {id:'test.cold',name:'Cinema',version:'1.0',resources:['catalog'],catalogs:[
    {type:'movie',id:'broken',name:'Offline'},{type:'movie',id:'other',name:'Terror'},
    {type:'series',id:'soap',name:'Novelas'},{type:'movie',id:'duplicate',name:'Clássicos'}]}:
  {metas:[{id:movie?'tt123':'tt456',name:movie?'Filme da lista':'Novela da lista'}]};
 return route.fulfill({headers,json});
});
await p.evaluate(()=>localStorage.setItem('brisa-play-playlists-v2',JSON.stringify([{mode:'all',url:'https://cold.example/manifest.json',title:'Cinema'}])));
await p.reload();
await p.waitForFunction(()=>sources.size===2 && nextLibraryPage()?.retry);
await p.click('#home-genres');
await p.selectOption('#topic',{label:'Clássicos'});
assert.equal(await p.locator('.shelf-grid li').count(),1);
await p.click('[data-page-link=novels]');
assert.equal(await p.locator('.shelf-grid li').count(),1);
assert.deepEqual(errors,[]); console.log("OK");
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1})
