import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {setup,importRows} from './catalog.mjs';
import {importer} from './importer.mjs';

async function fixture(t){
  const db=new DatabaseSync(':memory:');setup(db);
  const {server,key}=importer(db,async path=>{
    if(path.startsWith('?')) return [{mal_id:7,title:'Sky',year:2020}];
    if(path.endsWith('/characters')) return [{character:{mal_id:33,name:'Test'},role:'Main'}];
    return {title:'Sky '+path};
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.close();db.close();});
  const origin=`http://127.0.0.1:${server.address().port}`;
  async function post(path,input,status=200,token=key){
    const res=await fetch(origin+'/'+path,{method:'POST',headers:{origin,'X-Import':token},body:JSON.stringify(input)});
    assert.equal(res.status,status);return res.json();
  }
  return {db,post,origin};
}
test('Local preview is read-only, validates rows and requires a single confirmation',async t=>{
  const {db,post,origin}=await fixture(t);
  for(const path of ['/','/?demo','/import.mjs','/style.css']) assert.equal((await fetch(origin+path)).status,200);
  const input={kind:'tsv',text:'a\tHero\tSky\t1\na\tHero\tSky\t1\na\tHero\tSea\t1'};
  await post('preview',input,403,'wrong');
  await post('preview',{...input,text:input.text+'\nb\tName\t\t9'},400);
  const {id,plan}=await post('preview',input);
  assert.equal(plan[0].rank,0);
  assert.deepEqual(plan.map(r=>r.action),['add','skip','extend']);
  const lookup=db.prepare("SELECT * FROM catalog WHERE source='local:a'");
  assert.equal(lookup.get(),undefined);
  assert.deepEqual(await post('apply',{id}),{added:1,extended:1});
  assert.equal(lookup.get().title,'Sky · Sea');
  await post('apply',{id},409);
  assert.ok((await post('preview',input)).plan.every(r=>r.action==='skip'));
});
test('Selected rows across pages, invalid indices and dependent titles',async t=>{
  const {db,post}=await fixture(t);
  const lines=Array.from({length:60},(_,i)=>`${i}\tHero ${i}\tSky\t1`);
  lines.push('1\tHero 1\tSea\t1','1\tHero 1\tSea\t1');
  const input={kind:'tsv',text:lines.join('\n')};
  let {id}=await post('preview',input);
  for(const selected of [[],[1,1],[61],[-1],[62],['1']]) await post('apply',{id,selected},400);
  await post('apply',{id,selected:[60]},400);
  const read=db.prepare("SELECT title FROM catalog WHERE source LIKE 'local:%' ORDER BY id");
  assert.equal(read.all().length,0);
  id=(await post('preview',input)).id;
  assert.deepEqual(await post('apply',{id,selected:[60,52,1]}),{added:2,extended:1});
  assert.deepEqual(read.all().map(r=>r.title),['Sky · Sea','Sky']);
});
test('Jikan search, seasons, JSON, stale draft rollback',async t=>{
  const {db,post}=await fixture(t);
  assert.equal((await post('search',{query:'Sky'})).items[0].id,7);
  const draft=await post('preview',{kind:'mal',ids:'7 8 7'});
  assert.equal(draft.plan[0].rank,0);
  assert.deepEqual(draft.plan.map(r=>r.action),['add','extend']);
  importRows(db,[{source:'mal:33',name:'Test',title:'Other',rank:1}]);
  await post('apply',{id:draft.id},400);
  const lookup=db.prepare("SELECT * FROM catalog WHERE source='mal:33'");
  assert.equal(lookup.get().title,'Other');
  const text=JSON.stringify({data:[{character:{mal_id:33,name:'Test',images:{}}}]});
  const json=await post('preview',{kind:'json',title:'Sky',text});
  await post('apply',{id:json.id});
  assert.equal(lookup.get().picture,null);
  assert.equal(lookup.get().title,'Other · Sky');
});

test('Editing a claimed card preserves ownership and rejects stale or invalid edits',async t=>{
  const {db,post}=await fixture(t);
  db.exec(`CREATE TABLE accounts(id TEXT,name TEXT); INSERT INTO accounts VALUES('private-id','Player');
    UPDATE catalog SET owner='private-id',picture=42 WHERE id=0`);
  const find=async()=> (await post('rarity',{query:'#1'})).items[0];
  const original=await find();
  assert.equal(original.holder,'Player');assert.equal(original.owner,undefined);
  const edit={original,name:'   ',title:'Season',paused:true};
  await post('rank',{id:0,rank:3,edit},400);
  edit.name='Star';
  await post('rank',{id:0,rank:3,edit});
  await post('rank',{id:0,rank:1,edit},400);
  const card=await find();
  assert.equal(card.paused,1);assert.equal(card.rank,3);assert.equal(card.title,'Season');assert.equal(card.name,'Star');
  await post('rank',{id:0,rank:null,edit:{...edit,original:card,paused:false}});
  assert.equal((await find()).paused,0);
  const saved=db.prepare('SELECT owner,picture FROM catalog WHERE id=0').get();
  assert.equal(saved.owner,'private-id');assert.equal(saved.picture,42);
});
test('Local rank override persists, validates input and can return to automatic',async t=>{
  const {db,post}=await fixture(t);
  const card=()=>db.prepare('SELECT * FROM catalog WHERE id=0').get();
  assert.equal((await post('rarity',{query:'Иней'})).items[0].id,0);
  await post('rank',{id:0,rank:4},403,'wrong');
  await post('rank',{id:0,rank:6},400);
  assert.equal(card().rank,0);
  await post('rank',{id:0,rank:4});
  setup(db);
  assert.equal(card().rank,4);
  assert.equal(card().manualRank,4);
  await post('rank',{id:0,rank:null});
  assert.equal(card().manualRank,null);
  assert.equal(card().rank,0);
});