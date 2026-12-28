import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { createInterface } from 'node:readline/promises';
import { setup, importRows } from './catalog.mjs';

export function table(text){
  return text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(s=>s.trim()).map(line=>{
    const [id,name,title]=line.split('\t');
    return {source:id.trim()?'local:'+id.trim():null,name,title};
  });
}
export async function anime(id,get){
  if(!/^[1-9]\d{0,8}$/.test(id)) throw Error('Нужен числовой ID тайтла');
  const {title}=await get(id);
  const list=await get(id+'/characters');
  return characters(title,list);
}
export function characters(title,list){
  return list.map(({character})=>({source:Number.isSafeInteger(character.mal_id)?'mal:'+character.mal_id:null,
    name:character.name,title}));
}
export async function get(path){
  for(let i=0;i<3;i++){
    await wait(1100+i*3000);
    const r=await fetch('https://api.jikan.moe/v4/anime/'+path,{signal:AbortSignal.timeout(30000)});
    if(r.status===429) continue;
    if(!r.ok) throw Error('Jikan HTTP '+r.status);
    return (await r.json()).data;
  }
  throw Error('Лимит Jikan. Повтори позже.');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  let [command,...args]=process.argv.slice(2);
  let title;
  if(!command){
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try{
      console.log('1. MyAnimeList через Jikan\n2. Таблица TSV\n3. Сохранённый JSON Jikan\n4. Назначить модератора\n5. Снять права');
      command=['','mal','tsv','json','grant','revoke'][Number(await rl.question('Выбери пункт: '))];
      if(command==='mal') args=(await rl.question('ID аниме через пробел: ')).trim().split(/[ ,;]+/);
      else if(command==='tsv'||command==='json'){
        args=[(await rl.question('Путь к файлу: ')).trim().replace(/^"|"$/g,'')];
        if(command==='json') title=await rl.question('Название тайтла: ');
      }else if(command) args=[(await rl.question('Ник игрока: ')).trim()];
    }finally{rl.close();}
  }else if(command==='json') title=args.shift();
  const db=new DatabaseSync(new URL('./game.sqlite',import.meta.url));
  try{
    db.exec('PRAGMA busy_timeout=5000');
    setup(db);
    if(!args.length) throw Error('Укажи mal ID…, tsv путь, grant ник или revoke ник');
    for(const arg of args){
      try{
        if(command==='grant'||command==='revoke'){
          const user=db.prepare('SELECT id FROM accounts WHERE login=?').get(arg.toLowerCase());
          if(!user) throw Error('Аккаунт не найден');
          db.prepare(command==='grant'?'INSERT OR IGNORE INTO moderators VALUES(?)':'DELETE FROM moderators WHERE id=?').run(user.id);
          console.log(arg,command);continue;
        }
        let rows;
        if(command==='mal') rows=await anime(arg,get);
        else if(command==='tsv') rows=table(readFileSync(arg,'utf8'));
        else if(command==='json') rows=characters(title,JSON.parse(readFileSync(arg,'utf8').replace(/^\uFEFF/,'')).data);
        else throw Error('Неизвестная команда');
        console.log(arg, 'строк:',rows.length,'новых карт:',importRows(db,rows));
      }catch(e){console.error(arg,e.message);process.exitCode=1;}
    }
  }finally{db.close();}
}