import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {game} from './server.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('Account migration, two clients, chat, wishlist and ranking',async t=>{
  const server=game(':memory:',()=>360000000);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url=`http://127.0.0.1:${server.address().port}`;
  function client(){
    let cookie='';
    return async (path='state',body,status=200)=>{
      const r=await fetch(`${url}/${path}`,{method:'POST',headers:{'x-game':'1','x-period':'100',cookie},body:JSON.stringify(body)});
      assert.equal(r.status,status,path);
      cookie=r.headers.get('set-cookie')?.split(';')[0]??cookie;
      return r.json();
    };
  }
  const a=client(),b=client(),c=client();
  const creds={name:'Луна',password:'test-password'};
  await a(); await b(); await c();
  await a('like/0',null,409);
  await a('roll');
  const card=(await a('claim/0')).collection[0];
  await a('wish/3');
  assert.deepEqual((await a('register',creds)).collection,[card]);
  await a('like/'+card);
  assert.equal((await a('like/'+card)).catalog[card].likes,1);
  assert.deepEqual((await b()).liked,[]);
  assert.equal((await b()).catalog[card].likes,1);
  await a('like/9999',null,409);
  await a('rank',{id:card,rank:5},404);
  await b('register',creds,400);
  await b('chat',{text:'hello'},409);
  await b('register',{...creds,name:'Астра'});
  await a('chat',{text:'Привет!'});
  await a('chat',{text:'Второе'},409);
  const other=await b();
  assert.equal(other.chat[0].text,'Привет!');
  assert.equal(other.leaders[0].name,'Луна');
  assert.deepEqual(other.collection,[]);
  assert.equal((await a('logout')).registered,false);
  await c('login',{...creds,password:'incorrect'},400);
  const back=await c('login',creds);
  assert.deepEqual(back.liked,[card]);
  assert.equal((await c('unlike/'+card)).catalog[card].likes,0);
  assert.deepEqual(back.wishes,[3]);
  assert.deepEqual(back.collection,[card]);
  assert.equal(back.canClaim,false);
  assert.deepEqual((await c('wish/3')).wishes,[]);
});

test('Independent players, history, claim and reset boundaries',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lunaria-'));
  let period=100,server,url;
  async function boot(){
    server=game(join(dir,'test.db'),()=>period*3600000);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    url=`http://127.0.0.1:${server.address().port}`;
  }
  async function stop(){server.close();await once(server,'close');}
  t.after(async()=>{if(server.listening) await stop();rmSync(dir,{recursive:true});});
  await boot();
  const a={},b={};
  async function api(user,path='state',status=200,hour=period){
    const r=await fetch(`${url}/${path}`,{method:'POST',headers:{'x-game':'1','x-period':String(hour),cookie:user.cookie||''}});
    assert.equal(r.status,status);
    user.cookie??=r.headers.get('set-cookie').split(';')[0];
    return r.json();
  }
  for(const path of ['/','/style.css','/app.mjs','/cards.mjs']) assert.equal((await fetch(url+path)).status,200);
  await api(a);await api(b);
  await api(a,'claim/0',409);
  const first=(await api(a,'roll')).rolls[0];
  assert.equal((await api(b)).rolls.length,0);
  await api(a,'roll');
  assert.deepEqual((await api(a,'claim/0')).collection,[first]);
  await api(a,'claim/1',409);
  await Promise.all(Array.from({length:8},()=>api(a,'roll')));
  assert.equal((await api(a,'roll',409)).rolls.length,10);
  await api(b,'roll');await api(b,'claim/0');
  await stop(); await boot();
  assert.deepEqual((await api(a)).collection,[first]);
  assert.equal((await api(a)).rolls.length,10);
  period++;
  assert.equal((await api(a)).rolls.length,0);
  assert.equal((await api(a,'roll')).canClaim,false);
  await api(a,'claim/0',409);
  period++;
  assert.equal((await api(a,'roll')).canClaim,true);
  await api(a,'claim/0',409,period-1);
  assert.equal((await api(a,'claim/0')).collection.length,2);
});