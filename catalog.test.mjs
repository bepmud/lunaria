import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {game} from './server.mjs';
import {anime,table} from './manage.mjs';
import {importRows,setup,refreshRank} from './catalog.mjs';

test('Like thresholds in both directions, manual override and legacy migration',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE catalog(id INTEGER PRIMARY KEY,source TEXT UNIQUE,name TEXT,title TEXT,rank INTEGER,owner TEXT,picture INTEGER);
    INSERT INTO catalog VALUES(0,'base:0','Test','Sky',5,'owner',11);
    CREATE TABLE revision(n INTEGER);INSERT INTO revision VALUES(1)`);
  setup(db);
  const card=()=>db.prepare('SELECT * FROM catalog WHERE id=0').get();
  assert.equal(card().owner,'owner');assert.equal(card().picture,11);assert.equal(card().rank,0);
  const vote=db.prepare('INSERT INTO likes VALUES(0,?)');
  for(let n=1;n<=100;n++){
    vote.run(String(n));refreshRank(db,0);
    assert.equal(card().rank,[5,15,30,60,100].filter(v=>n>=v).length);
  }
  db.exec('UPDATE catalog SET manualRank=0; DELETE FROM likes WHERE player=\'100\'');
  refreshRank(db,0);
  assert.equal(card().likes,99);assert.equal(card().rank,0);
  db.exec('UPDATE catalog SET manualRank=NULL');refreshRank(db,0);
  assert.equal(card().rank,4);setup(db);assert.equal(card().rank,4);
  db.close();
});

test('Migration and bulk import preserve ownership, combine seasons and ignore images',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE players(token TEXT,data TEXT); INSERT INTO players VALUES ('first','{"collection":[2,2]}'),('second','{"collection":[2]}')`);
  setup(db); setup(db);
  assert.equal(db.prepare('SELECT owner FROM catalog WHERE id=2').get().owner,'first');
  assert.equal(db.prepare('SELECT count(*) n FROM original_collections').get().n,2);
  const get=path=>path.includes('/')?[{character:{mal_id:42,name:'Test',images:{}},role:'Main'}]:{title:'Season '+path};
  assert.equal(importRows(db,await anime('1',get)),1);
  assert.equal(importRows(db,await anime('2',get)),0);
  const c=db.prepare("SELECT * FROM catalog WHERE source='mal:42'").get();
  assert.equal(c.title,'Season 1 · Season 2');assert.equal(c.picture,null);
  const rows=table('x\tИней\tЗима\t1\ny\tЧайка\tМоре\t0');
  assert.equal(importRows(db,rows),2);assert.equal(importRows(db,rows),0);
  db.close();
});

test('Last card race, no lost claim or roll, owner only, private moderation and publication',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lunaria-check-')),file=join(dir,'test.db');
  const server=game(file,()=>360000000),db=new DatabaseSync(file);
  db.exec("UPDATE catalog SET owner='taken' WHERE id<>0");
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{db.close();server.close();await once(server,'close');rmSync(dir,{recursive:true});});
  const url=`http://127.0.0.1:${server.address().port}/`;
  function client(){
    let cookie='';
    return async(path='state',body,status=200)=>{
      const image=path.startsWith('picture/');
      const r=await fetch(url+path,{method:image?'GET':'POST',headers:{cookie,'x-period':'100','x-game':'1'},body});
      cookie=r.headers.get('set-cookie')?.split(';')[0]??cookie;
      assert.equal(r.status,status,path);
      return image?Buffer.from(await r.arrayBuffer()):r.json();
    };
  }
  const a=client(),b=client(),mod=client();
  for(const play of [a,b,mod]) await play();
  await mod('register',JSON.stringify({name:'Moderator',password:'password123'}));
  db.exec('INSERT INTO moderators SELECT id FROM accounts');
  for(const play of [a,b]) assert.deepEqual((await play('roll')).rolls,[0]);
  db.exec('UPDATE catalog SET paused=1 WHERE id=0');
  assert.equal((await a('claim/0',null,409)).canClaim,true);
  assert.deepEqual((await a('roll',null,409)).rolls,[0]);
  assert.equal((await b()).catalog[0].paused,1);
  db.exec('UPDATE catalog SET paused=0 WHERE id=0');
  await a('claim/0');
  assert.equal((await b('claim/0',null,409)).canClaim,true);
  assert.deepEqual((await b('roll',null,409)).rolls,[0]);
  await a('register',JSON.stringify({name:'Owner',password:'password123'}));
  const data=Buffer.alloc(480*660*3,100);
  await b('upload/0',data,409);await a('upload/0',data);
  await b('approve/1',null,403);await b('picture/1',null,404);
  assert.equal((await mod()).queue[0].card,0);
  assert.equal((await mod('picture/1')).toString('hex',0,8),'89504e470d0a1a0a');
  for(const reason of ['  ','a'.repeat(241)]) await mod('reject/1',JSON.stringify({reason}),409);
  assert.equal((await mod()).queue.length,1);
  const reason='Изображение обрезано';
  await mod('reject/1',JSON.stringify({reason}));
  assert.deepEqual((await a()).submissions[0],{card:0,status:'rejected',reason});
  assert.deepEqual((await b()).submissions,[]);
  await mod('picture/1',null,404);
  await a('upload/0',data);await mod('approve/2');
  assert.equal((await b()).catalog[0].picture,2);await b('picture/2');
  await a('upload/0',data);
  assert.equal((await a()).submissions[0].reason,null);
  await mod('reject/3',JSON.stringify({reason}));
  assert.equal((await b()).catalog[0].picture,2);await b('picture/2');
});

test('Existing pictures migrate once without losing approved data',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE pictures(id INTEGER PRIMARY KEY AUTOINCREMENT, card INTEGER, data BLOB, status TEXT);
    INSERT INTO pictures(card,data,status) VALUES(1,x'42','approved'); CREATE TABLE revision(n INTEGER); INSERT INTO revision VALUES(7)`);
  setup(db);setup(db);
  const old=db.prepare('SELECT reason,hex(data) AS value FROM pictures').get();
  assert.equal(old.reason,null);assert.equal(old.value,'42');
  db.close();
});