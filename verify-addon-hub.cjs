const fs=require('fs'),assert=require('assert/strict'),{chromium}=require('playwright-core');
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
const p=await b.newPage({viewport:{width:1250,height:840},deviceScaleFactor:.75});
const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});p.setDefaultTimeout(4500);
let version='1.0',hits=0;
const url='https://test.example/private/manifest.json?key=hidden';
await p.route('**/*',r=>{
 const u=new URL(r.request().url()),path=u.pathname;
 if(u.hostname==='test.example'){
  const headers={'access-control-allow-origin':'*'};
  if(path==='/blocked/manifest.json')return r.fulfill({status:403,headers,body:''});
  if(path==='/live.m3u')return r.fulfill({headers,body:'#EXTM3U\n#EXTINF:-1,Demo\nhttps://media.example/video.mp4'});
  hits++;
  return r.fulfill({headers,json:path.endsWith('manifest.json')?{id:'com.example',name:'Cinema de teste',description:'Demonstração de um catálogo.',version,behaviorHints:{configurable:true},resources:['catalog','meta'],catalogs:[{type:'movie',id:'featured',name:'Filmes'}]}:{metas:[{type:'movie',id:'tt1234567',name:'Teste',year:2024}]}})
 }
 if(u.hostname==='brisa.invalid'&&/^\/[a-z0-9_-]+\.(js|css|html|json|png)$/.test(path)&&fs.existsSync('src'+path))return r.fulfill({path:'src'+path});
 return r.fulfill({status:404,body:''});
});
const click=s=>p.locator(s).first().click(),tab=t=>click('[data-hub="'+t+'"]');
const button=t=>p.locator('#addon-hub').getByRole('button',{name:t,exact:true}).first().click();
const status=t=>p.waitForFunction(t=>document.querySelector('#hub-status').textContent.includes(t),t);
await p.goto('https://brisa.invalid/player.html');await click('#open-hub');await tab('discover');await tab('add');
await p.fill('#hub-url',url);await button('Testar');await status('Manifesto acessível');await button('Instalar');await status('Instalado');
assert(!(await p.locator('#addon-hub').innerText()).includes('key=hidden'));
await button('Ver ou copiar URL');await click('#reveal-list');assert.equal(await p.inputValue('#list-url'),url);await click('#cancel-list');
await tab('add');await p.fill('#hub-url',url);await button('Instalar');await status('já está instalada');await tab('installed');
version='1.2';await button('Atualizar');await status('Atualizado');assert((await p.locator('#hub-content').innerText()).includes('v1.2'));
await button('Desativar');let before=hits;await p.reload();await click('#open-hub');await button('Ativar');assert.equal(hits,before);
await tab('diagnostics');await button('Testar conexão');await status('Manifesto acessível');
await tab('add');await p.fill('#hub-url','https://test.example/blocked/manifest.json');await button('Testar');await status('403');
await p.fill('#hub-url','https://test.example/live.m3u');await p.selectOption('#hub-type','live');await button('Instalar');await status('Instalado');
await tab('installed');await p.setViewportSize({width:360,height:770});
assert(await p.locator('#addon-hub').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
await button('Remover');await click('#confirm-list');await tab('iptv');assert.equal(await p.locator('.hub-item').count(),1);
assert.deepEqual(errors,[]);console.log('PASS install/reveal/duplicate/update/disable/reload/activate/check/403/IPTV/remove/mobile');
}finally{await b.close()}})().catch(e=>{console.error(e);process.exit(1)})
