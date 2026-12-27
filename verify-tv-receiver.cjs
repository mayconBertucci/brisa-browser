const {chromium}=require('playwright-core'),fs=require('fs'),http=require('http'),assert=require('assert/strict');
const bytes=fs.readFileSync(process.argv[2]);
let state={},progress,paired=false,action,queue=[],base;
const server=http.createServer(async(req,res)=>{
 const path=req.url.split('?')[0];const json=o=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(o))};
 if(path==='/test.mp4'){
  const pos=Number((req.headers.range||'').match(/bytes=(\d+)/)?.[1]||0);
  res.writeHead(206,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Range':'bytes '+pos+'-'+(bytes.length-1)+'/'+bytes.length,'Content-Length':bytes.length-pos});return res.end(bytes.subarray(pos))}
 if(path==='/player-tv')return json(queue.shift()??null);
 if(path==='/player-tv-read')return json(null);
 if(path==='/pair'){paired=true;return res.end('test-token')}
 if(path==='/state')return json({...state,duplex:true,media:base+'/test.mp4'});
 if(path==='/progress'||path==='/action'){let body='';for await(const chunk of req)body+=chunk;if(path==='/progress'){progress=JSON.parse(body);return json({...state,duplex:true,media:base+'/test.mp4'})}else action=body;res.writeHead(204);return res.end()}
 if(/^\/[a-z0-9_-]+\.(js|css|html|json|png)$/.test(path)&&fs.existsSync('src'+path)){
 res.setHeader('content-type',({'js':'text/javascript','css':'text/css','html':'text/html','json':'application/json','png':'image/png'})[path.split('.').pop()]+';charset=utf-8');return res.end(fs.readFileSync('src'+path))}
 res.writeHead(404);res.end()
});
(async()=>{server.listen(0,'127.0.0.1');await require('events').once(server,'listening');base='http://127.0.0.1:'+server.address().port;
const b=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
try {
 const pc=await b.newPage(),tv=await b.newPage({viewport:{width:1280,height:720},deviceScaleFactor:0.6});
 for(const page of [pc,tv]){page.setDefaultTimeout(7500);page.on('pageerror',e=>console.log('Error',e.message));await page.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())}
 await pc.exposeFunction('bridge',msg=>{
  if(msg.brisaTransport==='discover')queue.push([{name:'TV de teste'}]);
  if(msg.brisaTransport==='cast'){assert.equal(msg.remoteSecret.length,48);assert.notEqual(msg.remoteSecret,msg.token);queue.push({address:base,pin:'123456'})}
  if(msg.brisaTransport==='tvremote'){state=msg.state;queue.push({paired,progress,action,track:0});progress=null;action=null}
 });
 await pc.goto(base+'/player.html');await pc.evaluate(url=>{
  window.chrome.webview={postMessage:m=>window.bridge(m)};
  start({title:'Vídeo de teste',url:url+'/test.mp4',mode:'vod'},0);
 },base);
 await pc.waitForFunction(()=>video.currentTime>0.1);
 await pc.evaluate(()=>{session.entry.url='https://media.example/test.mp4';castVideo.click()});
 await pc.selectOption('#tv-mode','receiver');await pc.check('#tv-mirror');await pc.click('#tv-devices button');await pc.waitForSelector('.tv-pairing');
 await tv.goto(base+'/tv_remote.html');
 for(const key of '123456')await tv.keyboard.press(key);
 await tv.click('#connect');await tv.waitForFunction(()=>document.querySelector('video').currentTime>1);
 await pc.waitForFunction(()=>tvRequest?.playing&&!video.paused);
 await pc.evaluate(()=>togglePlayback());await tv.waitForFunction(()=>document.querySelector('video').paused);
 await pc.waitForFunction(()=>video.paused&&tvRequest.paused);
 console.log('PC pause OK');
 await tv.evaluate(()=>{document.querySelector('video').currentTime=18});
 await pc.waitForFunction(()=>Math.abs(video.currentTime-18)<.5);
 console.log('TV seek OK');
 await tv.evaluate(()=>document.querySelector('video').play());
 await pc.waitForFunction(()=>!video.paused);console.log('TV resume OK');
 await pc.evaluate(()=>skipBy(10));await tv.waitForFunction(()=>document.querySelector('video').currentTime>27);
 await pc.waitForFunction(()=>video.currentTime>27);console.log('PC skip OK');
 await pc.evaluate(()=>remoteCommand(tvRequest,'seek',6));await tv.waitForFunction(()=>document.querySelector('video').currentTime<10);console.log('Absolute seek OK');
 await pc.evaluate(()=>controlTv(tvRequest,'stop'));await pc.waitForFunction(()=>!tvRequest);console.log('Shutdown OK');
}finally{await b.close();server.close()}})().catch(e=>{console.error(e);process.exit(1)})
