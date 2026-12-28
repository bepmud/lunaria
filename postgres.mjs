import {createServer} from 'node:http';
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const derive=promisify(scrypt);
const digest=value=>createHash('sha256').update(value).digest('hex');
const secret=()=>randomBytes(32).toString('hex');
const hour=3600000;

function config(env=process.env){
  const url=(env.SUPABASE_URL||env.DATABASE_API_URL||'').replace(/\/$/,'');
  const key=env.SUPABASE_SERVICE_ROLE_KEY||env.DATABASE_API_KEY||'';
  if(!url||!key) throw Error('Для PostgreSQL нужны SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY.');
  return {url,key};
}

export function rpcClient({url,key},fetcher=fetch){
  const endpoint=`${url.replace(/\/$/,'')}/rest/v1/rpc/lunaria_game`;
  return async payload=>{
    const response=await fetcher(endpoint,{method:'POST',headers:{'Content-Type':'application/json',apikey:key},body:JSON.stringify({payload})});
    let data;
    try{data=await response.json();}catch{data={};}
    if(!response.ok) throw Error(data.message||`PostgreSQL RPC: HTTP ${response.status}`);
    return data;
  };
}

export async function preflight(options={}){
  const {url,key}=options.config||config(options.env);
  const rpc=rpcClient({url,key},options.fetcher);
  const result=await rpc({action:'health'});
  if(!Number.isSafeInteger(result.cards)||result.cards<1) throw Error('RPC ответил, но каталог не найден или миграция RPC ещё не применена.');
  return {ok:true,cards:result.cards};
}

async function body(req,limit=2*1024*1024){
  const parts=[];let size=0;
  for await(const part of req){size+=part.length;if(size>limit) return null;parts.push(part);}
  return Buffer.concat(parts);
}

export function postgresGame(options={}){
  const {url,key}=options.config||config(options.env);
  const rpc=options.rpc||rpcClient({url,key},options.fetcher);
  const assets=new Map(['index.html','style.css','app.mjs','cards.mjs'].map(name=>[
    name==='index.html'?'/':'/'+name,
    [name.endsWith('mjs')?'text/javascript':name.endsWith('css')?'text/css':'text/html',readFileSync(new URL('./public/'+name,import.meta.url))]
  ]));
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    const send=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
    const cookie=req.headers.cookie?.match(/(?:^|; *)player=([a-f0-9]{64})(?:;|$)/)?.[1];
    const setCookie=value=>res.setHeader('Set-Cookie',`player=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${process.env.SECURE_COOKIE==='1'?'; Secure':''}`);
    try{
      if(req.method==='GET'&&assets.has(req.url)){
        const [type,data]=assets.get(req.url);res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});return res.end(data);
      }
      const image=/^\/picture\/(\d+)$/.exec(req.url);
      if(image&&req.method==='GET'){
        if(!cookie) return send(404,{});
        const data=await options.image?.(digest(cookie),Number(image[1]))||await (async()=>{
          const response=await (options.fetcher||fetch)(`${url}/rest/v1/rpc/lunaria_image`,{method:'POST',headers:{'Content-Type':'application/json',apikey:key},body:JSON.stringify({session_hash:digest(cookie),image_id:Number(image[1])})});
          return response.ok?Buffer.from(await response.text().then(v=>JSON.parse(v)||''),'base64'):null;
        })();
        if(!data?.length) return send(404,{});
        res.writeHead(200,{'Content-Type':'image/png','X-Content-Type-Options':'nosniff'});return res.end(data);
      }
      if(req.method!=='POST'||req.headers['x-game']!=='1') return send(403,{});
      const fresh=cookie?null:secret(), raw=cookie||fresh, token=digest(raw);
      let nextCookie;
      const match=/^\/claim\/(\d)$/.exec(req.url), vote=/^\/(like|unlike)\/(\d+)$/.exec(req.url), wish=/^\/wish\/(\d+)$/.exec(req.url), upload=/^\/upload\/(\d+)$/.exec(req.url), review=/^\/(approve|reject)\/(\d+)$/.exec(req.url);
      if(!match&&!vote&&!wish&&!upload&&!review&&!['/state','/roll','/register','/login','/logout','/chat'].includes(req.url)) return send(404,{});
      const json=!upload, bytes=await body(req,upload?480*660*3+1:64*1024);
      if(bytes===null) return send(400,{message:'Слишком большой запрос.'});
      if(upload&&bytes.length!==480*660*3) return send(400,{message:'Неверный размер изображения.'});
      let input={};if(json&&bytes.length) try{input=JSON.parse(bytes);}catch{return send(400,{message:'Некорректный JSON.'});}
      let action=req.url.slice(1), payload={action:action==='state'?'state':action,token,period:req.headers['x-period'],revision:req.headers['x-revision']};
      if(fresh) payload.fresh=token;
      if(match) payload={...payload,action:'claim',index:Number(match[1])};
      if(vote) payload={...payload,action:vote[1],index:Number(vote[2])};
      if(wish) payload={...payload,action:'wish',index:Number(wish[1])};
      if(upload) payload={...payload,action:'upload',index:Number(upload[1]),image:bytes.toString('base64')};
      if(review) payload={...payload,action:review[1],index:Number(review[2]),reason:input.reason};
      if(req.url==='/chat') payload={...payload,action:'chat',text:input.text};
      if(req.url==='/logout'){
        const replacement=secret();
        payload={...payload,action:'logout',fresh:digest(replacement)};
        nextCookie=replacement;
      }
      if(req.url==='/register'||req.url==='/login'){
        const name=typeof input.name==='string'?input.name.trim():'';
        if(!/^[а-яёa-z0-9_]{3,18}$/i.test(name)||typeof input.password!=='string'||input.password.length<8||input.password.length>128) return send(400,{message:'Ник: 3–18 букв, цифр или _. Пароль: 8–128 символов.'});
        const next=secret();
        if(req.url==='/login'){
          const credentials=await (options.credentials|| (async login=>{const r=await (options.fetcher||fetch)(`${url}/rest/v1/rpc/lunaria_credentials`,{method:'POST',headers:{'Content-Type':'application/json',apikey:key},body:JSON.stringify({login_name:login})});return r.ok?r.json():null;}))(name.toLowerCase());
          if(!credentials) return send(400,{message:'Проверь ник и пароль.'});
          const verifier=await derive(input.password,credentials.salt,64);
          if(!timingSafeEqual(Buffer.from(credentials.verifier,'hex'),verifier)) return send(400,{message:'Проверь ник и пароль.'});
          payload.account=credentials.id;payload.login=name.toLowerCase();payload.action='login';payload.salt=credentials.salt;payload.verifier=verifier.toString('hex');
        }else{
          const salt=secret(),verifier=await derive(input.password,salt,64);
          payload.account=secret();payload.login=name.toLowerCase();payload.name=name;payload.salt=salt;payload.verifier=verifier.toString('hex');payload.action='register';
        }
        payload.fresh=digest(next);nextCookie=next;
      }
      if(req.url==='/logout') payload.action='logout';
      const result=await rpc(payload);const code=result.code||((result.error&&req.url!=='/state')?409:200);
      if(nextCookie&&!result.code&&!result.error)setCookie(nextCookie);
      if(fresh&&!result.code&&!result.error)setCookie(raw);
      if(result.error&&!result.code) return send(409,result);
      return send(code,{...result,thresholds:result.thresholds||[5,15,30,60,100],roster:result.roster||[result.player].filter(Boolean),online:result.online??(result.player?1:0)});
    }catch(error){console.error(error);return send(500,{message:'Ошибка PostgreSQL-сервера.'});}
  });
  return server;
}

export {config};

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.includes('--check')){
    try{const status=await preflight();console.log(`Supabase RPC доступен; карточек: ${status.cards}. Данные не изменены.`);}
    catch(error){console.error(`Проверка Supabase не пройдена: ${error.message}`);process.exitCode=1;}
  }else{
  const port=Number(process.env.PORT||3210),host='0.0.0.0';
  postgresGame().listen(port,host,()=>console.log(`Lunaria PostgreSQL: http://${host}:${port}`));
  }
}