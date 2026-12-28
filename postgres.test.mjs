import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {scrypt as scryptCallback,randomBytes} from 'node:crypto';
import {promisify} from 'node:util';
import {postgresGame,rpcClient,config,preflight} from './postgres.mjs';
const scrypt=promisify(scryptCallback);

test('PostgreSQL configuration never accepts an incomplete server setup',()=>{
  assert.throws(()=>config({SUPABASE_URL:'https://example.test'}),/SUPABASE_URL/);
  assert.deepEqual(config({SUPABASE_URL:'https://example.test/',SUPABASE_SERVICE_ROLE_KEY:'secret'}),{url:'https://example.test',key:'secret'});
});

test('RPC client uses the server key and sends the single JSON payload',async()=>{
  let request;
  const rpc=rpcClient({url:'https://example.test/',key:'server-key'},async(url,options)=>{
    request={url,options};
    return new Response(JSON.stringify({ok:true}),{status:200});
  });
  assert.deepEqual(await rpc({action:'state',token:'abc'}),{ok:true});
  assert.equal(request.url,'https://example.test/rest/v1/rpc/lunaria_game');
  assert.equal(request.options.headers.apikey,'server-key');
  assert.equal(request.options.headers.Authorization,undefined);
  assert.deepEqual(JSON.parse(request.options.body),{payload:{action:'state',token:'abc'}});
});

test('Preflight performs only a health RPC and returns a safe summary',async()=>{
  let requestBody;
  const status=await preflight({config:{url:'https://example.test',key:'hidden'},fetcher:async(_url,options)=>{
    requestBody=JSON.parse(options.body);
    return new Response(JSON.stringify({cards:14}),{status:200});
  }});
  assert.deepEqual(status,{ok:true,cards:14});
  assert.deepEqual(requestBody,{payload:{action:'health'}});
});

test('Preflight rejects a missing RPC function without logging secrets',async()=>{
  await assert.rejects(preflight({config:{url:'https://example.test',key:'hidden'},fetcher:async()=>new Response(JSON.stringify({message:'function missing'}),{status:404})}),/function missing/);
});

test('PostgreSQL HTTP adapter creates a guest and forwards game actions',async t=>{
  const calls=[];
  const server=postgresGame({config:{url:'https://example.test',key:'server-key'},fetcher:async(url,options)=>{
    calls.push({url,body:JSON.parse(options.body)});
    return new Response(JSON.stringify({period:100,rolls:[],collection:[],wishes:[],claimed:-1,picked:null,player:'Гость · ABC123',registered:false,fresh:true,revision:0,liked:[],thresholds:[5,15,30,60,100],catalog:[],submissions:[],queue:[],chat:[],leaders:[],canClaim:true,rollReset:1,claimReset:1,now:0}),{status:200});
  }});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const response=await fetch(`http://127.0.0.1:${server.address().port}/state`,{method:'POST',headers:{'X-Game':'1','X-Period':'100'}});
  assert.equal(response.status,200);
  assert.match(response.headers.get('set-cookie'),/^player=[a-f0-9]{64};/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.payload.action,'state');
  assert.match(calls[0].body.payload.token,/^[a-f0-9]{64}$/);
});

test('State response supplies fields required by the browser client',async t=>{
  const server=postgresGame({config:{url:'https://example.test',key:'server-key'},rpc:async()=>({period:100,rolls:[],collection:[],wishes:[],claimed:-1,picked:null,player:'Гость · ABC123',registered:false,revision:0,liked:[],catalog:[],submissions:[],queue:[],chat:[],leaders:[],canClaim:true,rollReset:1,claimReset:1,now:0})});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const response=await fetch(`http://127.0.0.1:${server.address().port}/state`,{method:'POST',headers:{'X-Game':'1'}});
  const state=await response.json();
  assert.equal(response.status,200);
  assert.deepEqual(state.thresholds,[5,15,30,60,100]);
  assert.deepEqual(state.roster,['Гость · ABC123']);
  assert.equal(state.online,1);
});

test('Registration, login with stored salt and logout use safe cookie transitions',async t=>{
  const calls=[],salt=randomBytes(32).toString('hex'),password='correct-horse';
  const verifier=(await scrypt(password,salt,64)).toString('hex');
  const rpc=async payload=>{
    calls.push(payload);
    return {period:100,rolls:[],collection:[],wishes:[],claimed:-1,picked:null,player:payload.action==='register'||payload.action==='login'?'Luna':'Гость · ABC123',registered:payload.action==='register'||payload.action==='login',revision:0,liked:[],thresholds:[5,15,30,60,100],catalog:[],submissions:[],queue:[],chat:[],leaders:[],canClaim:true,rollReset:1,claimReset:1,now:0};
  };
  const server=postgresGame({config:{url:'https://example.test',key:'server-key'},rpc,credentials:async login=>login==='luna'?{id:'account-id',salt,verifier}:null});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const origin=`http://127.0.0.1:${server.address().port}`;
  async function post(path,data,cookie){
    const response=await fetch(origin+'/'+path,{method:'POST',headers:{'X-Game':'1',...(cookie?{cookie}:{}),...(data instanceof Uint8Array?{}:{'Content-Type':'application/json'})},body:data instanceof Uint8Array?data:JSON.stringify(data)});
    return {response,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const guest=await post('state',{});
  const registered=await post('register',{name:'Luna',password},guest.cookie);
  assert.equal(registered.response.status,200);assert.equal(calls.at(-1).action,'register');
  assert.notEqual(registered.cookie,guest.cookie);
  const loggedOut=await post('logout',{},registered.cookie);
  assert.equal(loggedOut.response.status,200);assert.notEqual(loggedOut.cookie,registered.cookie);
  const loggedIn=await post('login',{name:'Luna',password},loggedOut.cookie);
  assert.equal(loggedIn.response.status,200);assert.equal(calls.at(-1).action,'login');
  assert.equal(calls.at(-1).salt,salt);assert.equal(calls.at(-1).verifier,verifier);
});

test('Failed account transition does not overwrite the current cookie',async t=>{
  const server=postgresGame({config:{url:'https://example.test',key:'server-key'},rpc:async payload=>{
    if(payload.action==='register') return {code:400,message:'Ник уже занят.'};
    return {period:100,rolls:[],collection:[],wishes:[],claimed:-1,picked:null,player:'Гость',registered:false,revision:0,liked:[],catalog:[],submissions:[],queue:[],chat:[],leaders:[],canClaim:true,rollReset:1,claimReset:1,now:0};
  }});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const origin=`http://127.0.0.1:${server.address().port}`;
  const first=await fetch(origin+'/state',{method:'POST',headers:{'X-Game':'1'}});
  const oldCookie=first.headers.get('set-cookie').split(';')[0];await first.arrayBuffer();
  const denied=await fetch(origin+'/register',{method:'POST',headers:{'X-Game':'1',cookie:oldCookie,'Content-Type':'application/json'},body:JSON.stringify({name:'Luna',password:'correct-horse'})});
  assert.equal(denied.status,400);assert.equal(denied.headers.get('set-cookie'),null);
});