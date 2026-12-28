import { randomInt } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { cards as base } from './public/cards.mjs';

export const thresholds=[5,15,30,60,100];
export const autoRank=likes=>thresholds.filter(min=>likes>=min).length;

// Called within the same write transaction as the vote or admin override.
export function refreshRank(db,id){
  const likes=db.prepare('SELECT count(*) n FROM likes WHERE card=?').get(id).n;
  db.prepare('UPDATE catalog SET likes=?,rank=coalesce(manualRank,?) WHERE id=?').run(likes,autoRank(likes),id);
}

export function transaction(db,fn){
  db.exec('BEGIN IMMEDIATE');
  try { const result=fn(); db.exec('COMMIT'); return result; }
  catch(e){db.exec('ROLLBACK');throw e;}
}

export function setup(db){
  transaction(db,()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS catalog(id INTEGER PRIMARY KEY, source TEXT UNIQUE, name TEXT, title TEXT, rank INTEGER, owner TEXT, picture INTEGER);
      CREATE INDEX IF NOT EXISTS pool ON catalog(owner,rank);
      CREATE TABLE IF NOT EXISTS likes(card INTEGER NOT NULL, player TEXT NOT NULL, PRIMARY KEY(card,player));
      CREATE INDEX IF NOT EXISTS likes_player ON likes(player);
      CREATE TABLE IF NOT EXISTS moderators(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS pictures(id INTEGER PRIMARY KEY AUTOINCREMENT, card INTEGER, data BLOB, status TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS pending ON pictures(card) WHERE status='pending';
      CREATE TABLE IF NOT EXISTS revision(n INTEGER);
      CREATE TRIGGER IF NOT EXISTS card_added AFTER INSERT ON catalog BEGIN UPDATE revision SET n=n+1; END;
      CREATE TRIGGER IF NOT EXISTS card_changed AFTER UPDATE ON catalog BEGIN UPDATE revision SET n=n+1; END;`);
    if(!db.prepare('PRAGMA table_info(pictures)').all().some(c=>c.name==='reason')) db.exec('ALTER TABLE pictures ADD COLUMN reason TEXT');
    if(!db.prepare('PRAGMA table_info(catalog)').all().some(c=>c.name==='manualRank')){
      db.exec(`ALTER TABLE catalog ADD COLUMN manualRank INTEGER CHECK(manualRank BETWEEN 0 AND 5);
        ALTER TABLE catalog ADD COLUMN likes INTEGER NOT NULL DEFAULT 0;
        UPDATE catalog SET rank=0;`);
    }
    if(!db.prepare('PRAGMA table_info(catalog)').all().some(c=>c.name==='paused')){
      db.exec('ALTER TABLE catalog ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)); UPDATE revision SET n=n+1');
    }
    if(db.prepare('SELECT n FROM revision').get()) return;
    db.exec('INSERT INTO revision VALUES(0)');
    const add=db.prepare('INSERT INTO catalog(id,source,name,title,rank) VALUES(?,?,?,?,?)');
    for(const c of base) add.run(c.id,'base:'+c.id,c.name,'Звёздные хранители',0);
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='players'").get()) return;
    const assign=db.prepare('UPDATE catalog SET owner=? WHERE id=? AND owner IS NULL');
    for(const {token,data} of db.prepare('SELECT token,data FROM players ORDER BY rowid').all()){
      const p=JSON.parse(data);
      const retained=p.collection.filter(id=>assign.run(token,id).changes);
      if(retained.length!==p.collection.length){
        db.exec('CREATE TABLE IF NOT EXISTS original_collections(token TEXT PRIMARY KEY,data TEXT)');
        db.prepare('INSERT INTO original_collections VALUES(?,?)').run(token,data);
        p.collection=retained;
        db.prepare('UPDATE players SET data=? WHERE token=?').run(JSON.stringify(p),token);
      }
    }
  });
}

export function previewRows(db,rows){
  const lookup=db.prepare('SELECT name,title,rank FROM catalog WHERE source=?');
  const seen=new Map();
  return rows.map((row,i)=>{
    const parts=[row.source,row.name,row.title];
    if(parts.some(s=>typeof s!=='string'||!s.trim()||s.length>300||/[\x00-\x1f]/.test(s)))
      throw Error(`Запись ${i+1}: нужны ID, имя и тайтл (до 300 символов).`);
    const [source,name,title]=parts.map(s=>s.trim().normalize());
    const old=seen.get(source) || lookup.get(source);
    if(!old){
      seen.set(source,{name,title,rank:0});
      return {source,name,title,rank:0,action:'add'};
    }
    const duplicate=old.title.split(' · ').includes(title);
    if(!duplicate) old.title+=' · '+title;
    seen.set(source,old);
    return {source,name:old.name,title,rank:old.rank,action:duplicate?'skip':'extend'};
  });
}

export function importRows(db,rows,preview){
  const insert=db.prepare('INSERT INTO catalog(source,name,title,rank) VALUES(?,?,?,?)');
  const extend=db.prepare("UPDATE catalog SET title=title || ' · ' || ? WHERE source=?");
  return transaction(db,()=>{
    const plan=previewRows(db,rows);
    if(preview && JSON.stringify(plan)!==JSON.stringify(preview)) throw Error('Каталог изменился. Повтори предпросмотр.');
    let added=0;
    for(const {source,name,title,rank,action} of plan){
      if(action==='add'){insert.run(source,name,title,rank);added++;}
      if(action==='extend') extend.run(title,source);
    }
    return added;
  });
}

export function draw(db){
  const weights=[500,250,150,70,25,5];
  const pools=db.prepare('SELECT rank,count(*) AS size FROM catalog WHERE owner IS NULL AND paused=0 GROUP BY rank').all();
  if(!pools.length) return null;
  let value=randomInt(pools.reduce((sum,p)=>sum+weights[p.rank],0));
  const {rank,size}=pools.find(p=>(value-=weights[p.rank])<0);
  return db.prepare('SELECT id FROM catalog WHERE owner IS NULL AND paused=0 AND rank=? LIMIT 1 OFFSET ?').get(rank,randomInt(size)).id;
}

// Only accept fixed-size RGB pixels, never serve the original file or its metadata.
function chunk(name,data){
  const buf=Buffer.alloc(data.length+12);
  buf.writeUInt32BE(data.length);
  buf.write(name,4);
  data.copy(buf,8);
  buf.writeUInt32BE(crc32(buf.subarray(4,-4)),buf.length-4);
  return buf;
}
export function portrait(rgb){
  const width=480,height=660,stride=width*3;
  if(rgb.length!==stride*height) throw Error('Invalid pixel count');
  const header=Buffer.alloc(13), pixels=Buffer.alloc((stride+1)*height);
  header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  for(let y=0;y<height;y++) rgb.copy(pixels,y*(stride+1)+1,y*stride,(y+1)*stride);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels,{level:1})),chunk('IEND',Buffer.alloc(0))]);
}