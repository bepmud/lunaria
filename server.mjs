import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setup, draw, portrait, refreshRank, thresholds } from './catalog.mjs';

const hour = 3600000;
const derive=promisify(scrypt);
const digest=value=>createHash('sha256').update(value).digest('hex');
const secret=()=>randomBytes(32).toString('hex');
async function readBody(req){
  const chunks=[];
  let size=0;
  for await(const chunk of req){
    if((size+=chunk.length)>2048) return null;
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString());}catch{return null;}
}
const assets = new Map(['index.html','style.css','app.mjs','cards.mjs'].map(name => [
  name === 'index.html' ? '/' : '/' + name,
  [name.endsWith('mjs') ? 'text/javascript' : name.endsWith('css') ? 'text/css' : 'text/html',
   readFileSync(new URL('./public/' + name, import.meta.url))]
]));

export function game(file = ':memory:', clock = Date.now) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS players(token TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts(login TEXT PRIMARY KEY, name TEXT, id TEXT UNIQUE, salt TEXT, verifier BLOB);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, id TEXT, expires INTEGER);`);
  setup(db);
  const load = db.prepare('SELECT data FROM players WHERE token=?');
  const save = db.prepare('INSERT OR REPLACE INTO players VALUES (?,?)');
  const online = new Map();
  const chat=[], attempts=new Map();
  const session=db.prepare('SELECT id FROM sessions WHERE token=? AND expires>?');
  const account=db.prepare('SELECT * FROM accounts WHERE login=?');
  const names=db.prepare('SELECT name FROM accounts WHERE id=?');
  const scores=db.prepare(`SELECT name,json_array_length(data,'$.collection') AS count
    FROM accounts JOIN players ON accounts.id=players.token ORDER BY count DESC,name LIMIT 20`);
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    const send = (code,body) => {
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method==='GET' && assets.has(req.url)) {
        const [type,data] = assets.get(req.url);
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
        return res.end(data);
      }
      const token=req.headers.cookie?.match(/(?:^|; *)player=([a-f0-9]{64})(?:;|$)/)?.[1];
      const hash=token && digest(token);
      const moderator=id=>!!id && !!db.prepare('SELECT 1 FROM moderators WHERE id=?').get(id);
      const image=/^\/picture\/(\d+)$/.exec(req.url);
      if(image && req.method==='GET'){
        const item=db.prepare('SELECT status,data FROM pictures WHERE id=?').get(Number(image[1]));
        if(!item || !(item.status==='approved'||(item.status==='pending'&&moderator(hash && session.get(hash,clock())?.id)))) return send(404,{});
        res.writeHead(200,{'Content-Type':'image/png','X-Content-Type-Options':'nosniff'});
        return res.end(item.data);
      }
      if (req.method!=='POST' || req.headers['x-game']!=='1') return send(403,{});
      const match = /^\/claim\/([0-9])$/.exec(req.url);
      const wish=/^\/wish\/(\d{1,10})$/.exec(req.url);
      const vote=/^\/(like|unlike)\/(\d{1,10})$/.exec(req.url);
      const upload=/^\/upload\/(\d{1,10})$/.exec(req.url);
      const review=/^\/(approve|reject)\/(\d{1,10})$/.exec(req.url);
      let pixels;
      if(upload){
        const size=480*660*3;
        if(!hash || Number(req.headers['content-length'])!==size) return send(400,{message:'Неверный размер изображения.'});
        const parts=[];
        for await(const part of req) parts.push(part);
        pixels=Buffer.concat(parts);
      }
      const auth=['/register','/login'].includes(req.url);
      if (!vote && !upload && !review && !wish && !auth && !match && !['/state','/roll','/logout','/chat'].includes(req.url)) return send(404,{});
      const body=auth || req.url==='/chat' || review?.[1]==='reject' ? await readBody(req) : null;
      const cookie=token=>{
        res.setHeader('Set-Cookie',`player=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${process.env.SECURE_COOKIE==='1'?'; Secure':''}`);
      };
      const logged=hash && session.get(hash,clock());
      let key=logged?.id || hash;
      let row=key && load.get(key);
      if(req.url==='/logout'){
        if(logged) db.prepare('DELETE FROM sessions WHERE token=?').run(hash);
        if(key) online.delete(key);
        row=null;
      }
      if(!row){
        if(!['/state','/logout'].includes(req.url)) return send(401,{message:'Обнови страницу для входа.'});
        const guest=secret();
        cookie(guest);
        key=digest(guest);
      }
      if(auth){
        const name=typeof body?.name==='string'?body.name.trim():'';
        const password=body?.password;
        if(logged || !/^[а-яёa-z0-9_]{3,18}$/i.test(name) || typeof password!=='string' || password.length<8 || password.length>128)
          return send(400,{message:'Ник: 3–18 букв, цифр или _. Пароль: 8–128 символов.'});
        const ip=req.socket.remoteAddress;
        for(const [address,v] of attempts) if(clock()>=v.until) attempts.delete(address);
        const limit=attempts.get(ip) || {count:0,until:clock()+60000};
        attempts.set(ip,limit);
        if(++limit.count>12) return send(429,{message:'Слишком много попыток. Подожди минуту.'});
        const login=name.toLowerCase(), register=req.url==='/register';
        const user=account.get(login), salt=user?.salt || secret();
        const verifier=await derive(password,salt,64);
        row=load.get(key);
        if(!row) return send(401,{message:'Обнови страницу.'});
        if(register && account.get(login)) return send(400,{message:'Ник уже занят.'});
        if(!register && (!user || !timingSafeEqual(user.verifier,verifier))) return send(400,{message:'Проверь ник и пароль.'});
        if(!register && JSON.parse(row.data).collection.length) return send(400,{message:'Сначала зарегистрируй гостевую коллекцию, чтобы не потерять её.'});
        const id=register?secret():user.id, nextToken=secret();
        db.exec('BEGIN IMMEDIATE');
        try{
          if(register){
            db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run(login,name,id,salt,verifier);
            save.run(id,row.data);
            db.prepare('UPDATE catalog SET owner=? WHERE owner=?').run(id,key);
          }
          db.prepare('DELETE FROM players WHERE token=?').run(key);
          db.prepare('DELETE FROM sessions WHERE expires<=?').run(clock());
          db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(nextToken),id,clock()+720*hour);
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        online.delete(key);
        cookie(nextToken);
        key=id;
        row=load.get(key);
      }
      const name=names.get(key)?.name;
      const admin=moderator(key);
      if(review && !admin) return send(403,{message:'Требуются права модератора.'});
      db.exec('BEGIN IMMEDIATE');
      if(row) row=load.get(key);
      const p = row ? JSON.parse(row.data) : {collection:[], claimed:-1};
      p.wishes??=[];
      const now = clock(), period = Math.floor(now/hour), cycle = Math.floor(period/2);
      let changed = p.period !== period;
      if(changed) Object.assign(p,{period,rolls:[],picked:null});
      let error;
      const stale = req.headers['x-period'] !== String(period);
      if(upload){
        const id=Number(upload[1]);
        if(!db.prepare('SELECT 1 FROM catalog WHERE id=? AND owner=?').get(id,key)) error='Только владелец может добавить изображение.';
        else if(db.prepare("SELECT 1 FROM pictures WHERE card=? AND status='pending'").get(id)) error='Уже на проверке.';
        else {
          db.prepare("DELETE FROM pictures WHERE card=? AND status='rejected'").run(id);
          db.prepare("INSERT INTO pictures(card,data,status) VALUES(?,?,'pending')").run(id,portrait(pixels));
        }
      } else if(review){
        const id=Number(review[2]);
        const item=db.prepare("SELECT card FROM pictures WHERE id=? AND status='pending'").get(id);
        if(!item) error='Заявка уже обработана.';
        else if(review[1]==='approve'){
          db.prepare("DELETE FROM pictures WHERE card=? AND status='approved'").run(item.card);
          db.prepare("UPDATE pictures SET status='approved' WHERE id=?").run(id);
          db.prepare('UPDATE catalog SET picture=? WHERE id=?').run(id,item.card);
        } else {
          const reason=typeof body?.reason==='string'?body.reason.trim():'';
          if(!reason || reason.length>240) error='Укажи причину отказа от 1 до 240 символов.';
          else db.prepare("UPDATE pictures SET status='rejected',data=NULL,reason=? WHERE id=?").run(reason,id);
        }
      } else if(req.url==='/chat'){
        const text=typeof body?.text==='string'?body.text.trim():'';
        if(!name) error='Для чата нужен аккаунт.';
        else if(!text || text.length>240) error='Сообщение должно содержать от 1 до 240 символов.';
        else if(now-(p.lastChat??-2000)<2000) error='Подожди две секунды.';
        else {
          chat.push({name,text,now});
          if(chat.length>50) chat.shift();
          p.lastChat=now; changed=true;
        }
      } else if(vote){
        const id=Number(vote[2]);
        if(!name) error='Войди в аккаунт, чтобы ставить лайки.';
        else if(!db.prepare('SELECT 1 FROM catalog WHERE id=?').get(id)) error='Нет такой карты';
        else {
          const sql=vote[1]==='like'?'INSERT OR IGNORE INTO likes(card,player) VALUES(?,?)':'DELETE FROM likes WHERE card=? AND player=?';
          if(db.prepare(sql).run(id,key).changes) refreshRank(db,id);
        }
      } else if(wish){
        const id=Number(wish[1]);
        if(!db.prepare('SELECT 1 FROM catalog WHERE id=?').get(id)) error='Нет такой карты';
        else {
          p.wishes=p.wishes.includes(id)?p.wishes.filter(v=>v!==id):[...p.wishes,id];
          changed=true;
        }
      } else if((match || req.url==='/roll') && stale) error='Начался новый час. История обновлена.';
      else if(req.url==='/roll') {
        if(p.rolls.length>=10) error='Роллы закончились';
        else {
          const id=draw(db);
          if(id===null) error='Нет доступных карт. Ролл сохранён.';
          else { p.rolls.push(id); changed=true; }
        }
      } else if(match) {
        const index = Number(match[1]);
        if(p.claimed===cycle) error='Клайм уже использован';
        else if(index>=p.rolls.length) error='Карта ещё не открыта';
        else if(!db.prepare('UPDATE catalog SET owner=? WHERE id=? AND owner IS NULL AND paused=0').run(key,p.rolls[index]).changes) error='Карта больше не доступна. Клайм сохранён.';
        else {
          p.collection.unshift(p.rolls[index]);
          p.claimed=cycle;
          p.picked=index;
          changed=true;
        }
      }
      if(changed) save.run(key,JSON.stringify(p));
      const revision=db.prepare('SELECT n FROM revision').get().n;
      const liked=db.prepare('SELECT card FROM likes WHERE player=?').all(key).map(r=>r.card);
      const catalog=String(revision)===req.headers['x-revision']?undefined:db.prepare('SELECT id,name,title,rank,likes,manualRank,picture,paused,owner IS NOT NULL AS taken FROM catalog ORDER BY id').all();
      const submissions=db.prepare(`SELECT card,status,reason FROM pictures JOIN catalog ON catalog.id=card WHERE owner=? AND status!='approved'`).all(key);
      const queue=admin?db.prepare("SELECT id,card FROM pictures WHERE status='pending' ORDER BY id").all():[];
      db.exec('COMMIT');
      const player=name || 'Гость · '+key.slice(0,6).toUpperCase();
      online.set(key,{now,player});
      for(const [id,last] of online) if(now-last.now>45000) online.delete(id);
      send(error?409:200,{...p,error,now,revision,catalog,liked,thresholds,admin,submissions,queue,rollReset:(period+1)*hour,claimReset:(cycle+1)*2*hour,
        canClaim:p.claimed!==cycle,online:online.size,player,registered:!!name,chat,
        roster:[...online.values()].map(v=>v.player),leaders:scores.all()});
    } catch(e) { if(db.isTransaction) db.exec('ROLLBACK');console.error(e);send(500,{}); }
  });
  server.on('close',()=>db.close());
  return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.PORT || 3210);
  const host=process.env.HOST || '127.0.0.1';
  game(new URL('./game.sqlite',import.meta.url)).listen(port,host,()=>{
    const url=`http://127.0.0.1:${port}`;
    console.log(`Lunaria: ${url}`);
    if(host==='0.0.0.0') for(const ip of Object.values(networkInterfaces()).flat()){
      if(ip.family==='IPv4' && !ip.internal) console.log(`Join: http://${ip.address}:${port}`);
    }
    if(process.argv.includes('--open')){
      spawn('cmd.exe',['/d','/c','start','""','msedge.exe',`--app=${url}`],{windowsVerbatimArguments:true});
    }
  });
}