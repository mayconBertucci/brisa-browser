const fs=require('fs'),assert=require('assert/strict'),{chromium}=require('playwright-core');
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
const p=await b.newPage({viewport:{width:1250,height:840},deviceScaleFactor:.75});
const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});p.setDefaultTimeout(4500);
let version='1.0',hits=0,offline=false;
const url='https://test.example/private/manifest.json?key=hidden';
await p.route('**/*',r=>{
 const u=new URL(r.request().url()),path=u.pathname;
 if(u.hostname==='images.metahub.space')return r.fulfill({path:'src/play-icon.png'});
 if(u.hostname==='test.example'){
  const headers={'access-control-allow-origin':'*'};
  if(offline)return r.fulfill({status:503,headers,body:''});
  if(path==='/blocked/manifest.json')return r.fulfill({status:403,headers,body:''});
  if(path==='/live.m3u')return r.fulfill({headers,body:'#EXTM3U\n#EXTINF:-1,Demo\nhttps://media.example/video.mp4'});
  hits++;
  return r.fulfill({headers,json:path.endsWith('manifest.json')?{id:'com.example',name:'Cinema de teste',description:'Demonstração de um catálogo.',version,behaviorHints:{configurable:true},resources:['catalog','meta'],catalogs:[{type:'movie',id:'featured',name:'Filmes'}]}:{metas:[{type:'movie',id:'tt1234567',name:'Teste',year:2024,imdbRating:'8.2',poster:'https://test.example/poster.jpg',trailerStreams:[{ytId:'abcdefghijk'}]}]}})
 }
 if(u.hostname==='brisa.invalid'&&/^\/[a-z0-9_-]+\.(js|css|html|json|png)$/.test(path)&&fs.existsSync('src'+path))return r.fulfill({path:'src'+path});
 return r.fulfill({status:404,body:''});
});
const click=s=>p.locator(s).first().click(),tab=t=>click('[data-hub="'+t+'"]');
const button=t=>p.locator('#addon-hub').getByRole('button',{name:t,exact:true}).first().click();
const status=t=>p.waitForFunction(t=>document.querySelector('#hub-status').textContent.includes(t),t);
await p.goto('https://brisa.invalid/player.html');
await p.waitForSelector('#featured');
assert.equal(await p.innerText('#feature-title'),'DUNA');
await p.waitForSelector('#open-rooms');

await click('#feature-next');assert.equal(await p.innerText('#feature-title'),'Stranger Things');
await click('#feature-prev');await click('#feature-details');
assert.match(await p.innerText('#info-title'),/Duna/);

await p.waitForFunction(()=> document.querySelectorAll('#info-row button').length===6 && [...document.querySelectorAll('#info-row img')].every(i=>!i.hidden && i.naturalWidth));
for(const width of [1440,390]){
 await p.setViewportSize({width,height:900});
 const grid=await p.locator('#info-row').evaluate(el=>({rows:new Set([...el.children].map(c=>c.offsetTop)).size,overflow:el.scrollWidth>el.clientWidth+1}));
 assert.deepEqual(grid,{rows:2,overflow:false});
}
await p.setViewportSize({width:1250,height:840});
await click('#info-save');await click('#info-close');await p.reload();
await click('[data-page-link=saved]');await p.waitForSelector('#items .catalog-entry');
assert.equal(await p.locator('#items .catalog-entry').count(),1);
await click('#items .catalog-entry');await click('#info-save');await click('#info-close');
await click('[data-page-link=novels]');await p.waitForSelector('#items .catalog-entry');
assert.equal(await p.locator('#items .catalog-entry').count(),3);
await click('[data-page-link=series]');assert.equal(await p.locator('#items .catalog-entry').count(),5);
await click('[data-page-link=movie]');assert.equal(await p.locator('#items .catalog-entry').count(),8);
await click('#nav-search');await p.fill('#search','Interestelar');await p.waitForFunction(()=>document.querySelectorAll('#items .catalog-entry').length===1);
await click('#brand-home');
await p.evaluate(()=>{showAddonSources(catalog.find(e=>e.imdb==='tt0138257'))});
await p.waitForFunction(()=>document.querySelectorAll('#addon-details .related-titles button').length===6 && [...document.querySelectorAll('#addon-details .related-titles img')].filter(i=>!i.hidden && i.naturalWidth).length===6);
console.log('PASS six covers for O Rei do Gado');
await p.evaluate(()=>stop());

for(const width of [1440,1024,390,350]){
 await p.setViewportSize({width,height:900});

 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'width '+width);
}
await p.setViewportSize({width:1250,height:840});
await click('#open-hub');await tab('discover');await tab('add');
await p.fill('#hub-url',url);await button('Testar');await status('Manifesto acessível');await button('Instalar');await status('Instalado');
await p.waitForSelector('[data-health=up]');
offline=true;await button('Verificar todos');await status('0 de 1');await p.waitForSelector('[data-health=down]');

offline=false;await button('Verificar todos');await status('1 de 1');await p.waitForSelector('[data-health=up]');
assert(!(await p.locator('#addon-hub').innerText()).includes('key=hidden'));
await click('#hub-close');
await p.waitForSelector('#featured');
assert.equal(await p.innerText('#feature-title'),'Teste');
await p.selectOption('#minimum-rating','9');await p.waitForSelector('#featured',{state:'hidden'});
await p.selectOption('#minimum-rating','');await click('#items .catalog-entry');
await p.waitForSelector('.detail-trailer');
assert.equal(await p.getAttribute('.detail-trailer','href'),'https://www.youtube.com/watch?v=abcdefghijk');
await click('#open-hub');
await button('Ver ou copiar URL');await click('#reveal-list');assert.equal(await p.inputValue('#list-url'),url);await click('#cancel-list');
await tab('add');await p.fill('#hub-url',url);await button('Instalar');await status('já está instalada');await tab('installed');
version='1.2';await button('Atualizar');await status('Atualizado');assert((await p.locator('#hub-content').innerText()).includes('v1.2'));
await button('Desativar');let before=hits;await p.reload();await click('#open-hub');await p.waitForSelector('[data-health=off]');assert.equal(hits,before);await button('Ativar');await p.waitForSelector('[data-health=up]');await p.reload();await click('#open-hub');await p.waitForSelector('[data-health=up]');
await tab('diagnostics');await button('Testar conexão');await status('Manifesto acessível');
await tab('add');await p.fill('#hub-url','https://test.example/blocked/manifest.json');await button('Testar');await status('403');
await p.fill('#hub-url','https://test.example/live.m3u');await p.selectOption('#hub-type','live');await button('Instalar');await status('Instalado');
await tab('installed');await p.setViewportSize({width:360,height:770});
assert(await p.locator('#addon-hub').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
await button('Remover');await click('#confirm-list');await tab('iptv');assert.equal(await p.locator('.hub-item').count(),1);
assert.deepEqual(errors,[]);console.log('PASS install/reveal/duplicate/update/disable/reload/activate/check/403/IPTV/remove/mobile');
}finally{await b.close()}})().catch(e=>{console.error(e);process.exit(1)})
