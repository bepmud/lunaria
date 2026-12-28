import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {anime,characters,get,table} from './manage.mjs';
import {previewRows,importRows,setup,transaction,refreshRank,autoRank} from './catalog.mjs';
import {ranks} from './public/cards.mjs';

async function parse(input,load){
  if(input.kind==='tsv') return table(input.text);
  if(input.kind==='json'){
    const list=JSON.parse(input.text.replace(/^\uFEFF/,'')).data;
    if(!Array.isArray(list)||!list.every(item=>item?.character)) throw Error('Нужен JSON /characters с массивом data.');
    return characters(input.title,list);
  }
  if(input.kind!=='mal') throw Error('Неизвестный формат.');
  const ids=[...new Set(input.ids.trim().split(/[\s,;]+/))];
  if(ids.length>20 || ids.some(id=>!/^\d{1,9}$/.test(id))) throw Error('Введи от 1 до 20 числовых ID.');
  const rows=[];
  for(const id of ids){
    try{rows.push(...await anime(id,load));}
    catch(e){throw Error(`Тайтл ${id}: ${e.message}. Проверь доступ к Jikan или используй JSON.`);}
  }
  return rows;
}

export function importer(db,load=get){
  const key=randomUUID();
  const demo=!db.prepare('PRAGMA database_list').get().file;
  const assets=new Map([['/','import.html'],['/import.mjs','import.mjs'],['/style.css','public/style.css']]);
  let pending,busy=false;
  const server=createServer(async(req,res)=>{
    const origin=`http://127.0.0.1:${server.address().port}`;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const reply=(code,data)=>{
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    if('http://'+req.headers.host!==origin) return reply(403,{});
    const path=req.url==='/?demo' && demo?'/':req.url;
    if(req.method==='GET' && assets.has(path)){
      const type=path==='/'?'html':path.endsWith('css')?'css':'javascript';
      res.writeHead(200,{'Content-Type':`text/${type}; charset=utf-8`});
      const content=readFileSync(new URL(assets.get(path),import.meta.url),'utf8');
      return res.end(path==='/' && demo?content.replace('Импорт в игровой каталог','Демо · временная база'):content);
    }
    if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-import']!==key) return reply(403,{error:'Открой окно заново через Импорт.cmd.'});
    if(busy) return reply(409,{error:'Дождись завершения текущего запроса.'});
    busy=true;
    try{
      const parts=[];
      let size=0;
      for await(const chunk of req){
        if((size+=chunk.length)>16*1024*1024) throw Error('Размер запроса больше 16 МБ. Раздели файл.');
        parts.push(chunk);
      }
      const input=JSON.parse(Buffer.concat(parts).toString());
      if(req.url==='/rarity'){
        const term=String(input.query||'').trim().toLowerCase();
        const items=[];
        const accounts=db.prepare("SELECT 1 FROM sqlite_master WHERE name='accounts'").get();
        const nickname=accounts?'(SELECT name FROM accounts WHERE accounts.id=catalog.owner)':'NULL';
        const sql=`SELECT id,name,title,likes,rank,manualRank,paused,
          CASE WHEN owner IS NULL THEN NULL ELSE coalesce(${nickname},'Гость · '||upper(substr(owner,1,6))) END AS holder FROM catalog ORDER BY id`;
        for(const card of db.prepare(sql).iterate()){
          if(/^#?\d+$/.test(term)?String(card.id+1)!==term.replace('#',''):!(card.name+' '+card.title).toLowerCase().includes(term)) continue;
          items.push({...card,automatic:autoRank(card.likes)});
          if(items.length===50) break;
        }
        return reply(200,{items,ranks});
      }
      if(req.url==='/rank'){
        const {id,rank}=input;
        if(!Number.isSafeInteger(id) || (rank!==null && (!Number.isInteger(rank)||rank<0||rank>=ranks.length))) throw Error('Недопустимый номер или редкость.');
        const card=transaction(db,()=>{
          if(input.edit!==undefined){
            const {name,title,paused,original}=input.edit;
            if([name,title].some(v=>typeof v!=='string'||!v.trim()||/[\x00-\x1f]/.test(v))||name.length>300||typeof paused!=='boolean'||!original) throw Error('Проверь имя, тайтл и доступность карты.');
            if(title!==original.title && title.length>5000) throw Error('Максимальная длина списка тайтлов — 5000 символов.');
            const change=db.prepare(`UPDATE catalog SET name=?,title=?,paused=? WHERE id=? AND name=? AND title=? AND paused=? AND manualRank IS ?`);
            if(!change.run(name.trim().normalize(),title.trim().normalize(),Number(paused),id,original.name,original.title,original.paused,original.manualRank).changes)
              throw Error('Карточка изменилась. Обнови поиск и проверь данные.');
          }
          if(!db.prepare('UPDATE catalog SET manualRank=? WHERE id=?').run(rank,id).changes) throw Error('Карта не найдена.');
          refreshRank(db,id);
          return db.prepare('SELECT name,rank FROM catalog WHERE id=?').get(id);
        });
        return reply(200,{name:card.name,rarity:ranks[card.rank]});
      }
      if(req.url==='/search'){
        const query=input.query.trim();
        if(query.length<2 || query.length>100) throw Error('Введи от 2 до 100 символов.');
        const data=await load('?limit=12&q='+encodeURIComponent(query));
        return reply(200,{items:data.map(({mal_id,title,year})=>({id:mal_id,title,year}))});
      }
      if(req.url==='/preview'){
        pending=null;
        const rows=await parse(input,load);
        if(!rows.length || rows.length>20000) throw Error('Нужно от 1 до 20 000 записей.');
        const plan=previewRows(db,rows);
        pending={rows,plan,id:randomUUID()};
        return reply(200,{plan,id:pending.id});
      }
      if(req.url==='/apply'){
        if(!pending || input.id!==pending.id) return reply(409,{error:'Повтори предпросмотр.'});
        let {plan,rows}=pending;
        if(input.selected!==undefined){
          const indices=input.selected;
          if(!Array.isArray(indices)||!indices.length||indices.some(i=>!Number.isInteger(i)||!plan[i]||plan[i].action==='skip')||new Set(indices).size!==indices.length)
            return reply(400,{error:'Выбери строки для импорта без повторов.'});
          const selected=new Set(indices);
          rows=rows.filter((_,i)=>selected.has(i));
          plan=plan.filter((_,i)=>selected.has(i));
        }
        pending=null;
        const added=importRows(db,rows,plan);
        return reply(200,{added,extended:plan.filter(p=>p.action==='extend').length});
      }
      reply(404,{});
    }catch(e){reply(400,{error:e.message});}
    finally{busy=false;}
  });
  return {server,key};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const demo=process.argv.includes('--demo');
  const file=new URL('./game.sqlite',import.meta.url);
  if(!demo && !existsSync(file)) throw Error('Сначала запусти игру для создания каталога.');
  const db=new DatabaseSync(demo?':memory:':file);
  if(demo) setup(db);
  db.exec('PRAGMA busy_timeout=5000');
  if(!db.prepare('PRAGMA table_info(catalog)').all().some(c=>c.name==='paused')) throw Error('Сначала запусти обновлённую игру.');
  const {server,key}=importer(db);
  server.listen(0,'127.0.0.1',()=>{
    const url=`http://127.0.0.1:${server.address().port}/${demo?'?demo':''}#${key}`;
    console.log('Закрой это окно для остановки импорта. Не передавай ссылку другим людям.');
    spawn('cmd.exe',['/d','/c','start','""','msedge.exe',`--app=${url}`],{windowsVerbatimArguments:true});
  });
}