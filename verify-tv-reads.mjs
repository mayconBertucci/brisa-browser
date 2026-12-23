import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import vm from "node:vm";

const source = readFileSync(new URL("./src/player.js",import.meta.url),"utf8");
const read = source.slice(source.indexOf("async function readTvBytes"),source.indexOf("async function serveTvReads"));
const url = "https://media.example/episode";
function response(status,body,headers) {
  const result = new Response(body,{status,headers});
  Object.defineProperty(result,"url",{value:url});
  return result;
}
for (const mode of ["full","partial","hidden","wrong"]) {
  let gets=0, heads=0;
  const fetch=async (_,options)=>{
    if (options.method==="HEAD") {
      heads++;
      return response(200,null,{"content-length":"10"});
    }
    gets++;
    if (mode==="full") return response(200,"0123456789",{"content-length":"10"});
    const [start,end]=options.headers.Range.slice(6).split("-").map(Number);
    const headers={"content-length":String(end-start+1)};
    if(mode!=="hidden") headers["content-range"]="bytes "+(mode==="wrong"?2:start)+"-"+end+"/10";
    return response(206,"0123456789".slice(start,end+1),headers);
  };
  const readBytes=vm.runInNewContext(read+";readTvBytes",{fetch,makeSource:value=>new URL(value),btoa,mediaBase64:bytes=>Buffer.from(bytes).toString("base64")});
  const request={state:{entry:{url}},controller:new AbortController()};
  if (mode==="wrong") {
    await assert.rejects(readBytes(request,{begin:0,end:3}));
    continue;
  }
  let result="";
  for (const [begin,end] of [[0,3],[4,7],[8,9]]) {
    const chunk=await readBytes(request,{begin,end});
    assert.equal(chunk.total,10);
    result+=atob(chunk.tvBytes);
  }
  assert.equal(result,"0123456789");
  assert.equal(gets,mode==="full"?1:3);
  assert.equal(heads,mode==="hidden"?1:0);
}
console.log("OK - full stream, partial, hidden range, wrong offset");
