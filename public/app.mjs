import {colors,ranks} from './cards.mjs';
let cards=[],page=0,editing,albumKey;
const escapeText=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const art=c=>c.picture?`<img class="portrait" loading="lazy" src="/picture/${c.picture}" alt="">`:
  `<span class="empty"><span>✧</span><span>${escapeText(c.name.slice(0,2))}</span><small>№ ${c.id+1}</small></span>`;
const label=c=>`<h3>${escapeText(c.name)}</h3><p>${escapeText(c.title)}</p><small style="color:${colors[c.rank]}">${ranks[c.rank]}</small>`;
function likeButton(c){
  const liked=state.liked.includes(c.id);
  const next=state.thresholds[c.rank];
  const detail=c.manualRank!==null?'Задано администратором':next?`До уровня «${ranks[c.rank+1]}»: ${next-c.likes}`:'Высший уровень';
  return `<button class="like" data-like="${c.id}" aria-pressed="${liked}" title="${state.registered?liked?'Снять лайк':'Поставить лайк':'Войди, чтобы поставить лайк'}">${liked?'♥':'♡'} ${c.likes} · ${liked?'Нравится':'Лайк'}</button><small>${detail}</small>`;
}
const $=id=>document.getElementById(id);
let state, index=-1, busy=false, offset=0, lastUpdate=0, lastCard;
const remaining=end=>new Date(Math.max(0,end-Date.now()-offset)).toISOString().slice(11,19);
function tick(){
  if(state){
    $('rollTime').textContent=remaining(state.rollReset);
    $('claimTime').textContent=remaining(state.claimReset);
  }
  if(Date.now()-lastUpdate>($('club').hidden?15000:3000) || (state && Date.now()+offset>=state.rollReset && Date.now()-lastUpdate>1000)) request('state');
}
let catalogKey,chatKey;
function renderClub(){
  const {player,registered,roster,leaders,chat,wishes,collection}=state;
  $('profile').textContent=registered?player:'Войти / Профиль';
  $('identity').textContent=player;
  $('details').textContent=`Карт: ${collection.length} · Уникальных: ${new Set(collection).size} · Желаний: ${wishes.length}`;
  $('auth').hidden=registered;
  $('logout').hidden=!registered;
  $('message').disabled=$('send').disabled=!registered;
  $('message').placeholder=registered?'Напиши сообщение…':'Войди в профиль для общения';
  $('roster').replaceChildren(...roster.map(name=>{
    const el=document.createElement('div'); el.textContent='● '+name; return el;
  }));
  $('leaders').replaceChildren(...leaders.map(({name,count})=>{
    const el=document.createElement('li'); el.textContent=`${name} · ${count}`; return el;
  }));
  const log=$('messages');
  const updated=JSON.stringify(chat);
  if(chatKey!==updated){
    const bottom=log.scrollHeight-log.scrollTop-log.clientHeight<50;
    chatKey=updated;
    log.replaceChildren(...chat.map(({name,text,now})=>{
      const line=document.createElement('div'),author=document.createElement('span');
      author.textContent=`${new Date(now).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'})}  ${name}: `;
      line.append(author,text); return line;
    }));
    if(!chat.length) log.textContent='Чат пока пуст. Начни разговор!';
    if(bottom) log.scrollTop=log.scrollHeight;
  }
  const key=JSON.stringify([wishes,collection,state.revision,state.liked,registered,page,$('search').value]);
  if(catalogKey!==key){
    catalogKey=key;
    const query=$('search').value.trim().toLowerCase();
    const results=cards.filter(c=>(c.name+' '+c.title).toLowerCase().includes(query));
    const free=cards.filter(c=>!c.taken&&!c.paused).length;
    $('pool').textContent=`Свободно ${free} из ${cards.length}. У каждого персонажа только один владелец.`;
    $('page').textContent=`Найдено: ${results.length} · ${page+1} / ${Math.max(1,Math.ceil(results.length/30))}`;
    $('prev').disabled=!page;
    $('next').disabled=(page+1)*30>=results.length;
    $('catalogGrid').innerHTML=results.slice(page*30,page*30+30).map(c=>{
      const wanted=wishes.includes(c.id);
      return `<article>${art(c)}${label(c)}<p>${collection.includes(c.id)?'✓ В коллекции':c.taken?'Уже забрали':c.paused?'Временно вне пула':'В пуле'}</p>${likeButton(c)}<button data-wish="${c.id}" aria-pressed="${wanted}" ${c.taken&&!wanted?'disabled':''}>${wanted?'★ В желаниях':'☆ Хочу карту'}</button></article>`;
    }).join('');
  }
}
function render(){
  const {rolls,collection,canClaim,picked,online,wishes}=state;
  renderClub();
  const current=cards[rolls[index]];
  const preview=current || cards[9];
  $('online').textContent=`Чат · ${online} в сети`;
  $('total').textContent=collection.length;
  $('left').textContent=`${10-rolls.length}/10`;
  $('claimLeft').textContent=canClaim?'1/1':'0/1';
  const empty=cards.every(c=>c.taken||c.paused);
  $('roll').disabled=busy || rolls.length>=10 || empty;
  $('claim').disabled=busy || !canClaim || !current || !!current.taken || !!current.paused;
  $('claim').textContent=current?.taken?(collection.includes(current.id)?'♥ В коллекции':'Уже забрали'):'♡ Забрать';
  $('hint').textContent=!canClaim?'Клайм потрачен. Роллы по-прежнему доступны до лимита.':!current?'На обложке — Нокта. Нажми «Ролл», чтобы открыть карту.':'Один клайм на два часа. Карты меняются каждый час.';
  if(!current) $('hint').textContent='Нажми «Ролл», чтобы открыть персонажа. До клайма карта никому не принадлежит.';
  if(current?.taken && !collection.includes(current.id)) $('hint').textContent='Другой игрок забрал карту. Выбери другую из истории.';
  if(current?.paused&&!current.taken) $('hint').textContent='Карта временно вне пула. Выбери другую из истории.';
  if(empty) $('hint').textContent='Сейчас нет доступных карт. Роллы не расходуются.';
  $('tag').textContent=current?`✦ ${ranks[current.rank]}   /   № ${String(current.id+1).padStart(3,'0')}`:`✦ Персонажей: ${cards.length}`;
  $('tag').style.color=colors[preview.rank];
  $('name').textContent=current?(wishes.includes(current.id)?'★ ':'')+current.name:'Звёздные хранители';
  $('desc').textContent=current?.title || 'Открывай карты по одной. Забери персонажа первым и предложи свою иллюстрацию.';
  $('rollLike').innerHTML=current?likeButton(current):'';
  const key=`${state.player}:${state.period}:${index}:${preview.id}:${preview.picture}:${preview.rank}`;
  if(lastCard!==key){
    lastCard=key;
    $('card').innerHTML=current?art(current):'<span class="empty"><span>☾</span><span>?</span><small>LUNARIA</small></span>';
    $('card').style.setProperty('--glow',colors[preview.rank]);
  }
  $('history').innerHTML=Array.from({length:10},(_,i)=>{
    const c=cards[rolls[i]];
    return c?`<button data-slot="${i}" aria-label="${escapeText(c.name)}" title="${escapeText(c.name)}" class="${i===index?'selected':''} ${c.taken?'taken':''}">${art(c)}${wishes.includes(c.id)?'<em>★</em>':''}${i===picked?'<i>♥</i>':''}</button>`:`<button disabled>${String(i+1).padStart(2,'0')}</button>`;
  }).join('');
  const updated=JSON.stringify([state.revision,collection,state.liked,state.registered,state.submissions,state.admin,state.queue]);
  if(albumKey!==updated){
    albumKey=updated;
    $('summary').textContent=collection.length?`Собрано: ${collection.length} из ${cards.length}. Изображения публикуются после проверки.`:'Пока здесь пусто. Сделай ролл и нажми «Забрать».';
    $('grid').innerHTML=collection.map(id=>{
      const c=cards[id],{status,reason}=state.submissions.find(s=>s.card===id)||{};
      const feedback=reason?`<p class="rejection">Причина отказа: ${escapeText(reason)}</p>`:'';
      return `<article>${art(c)}${label(c)}${likeButton(c)}${feedback}<button data-edit="${id}" ${status==='pending'?'disabled':''}>${status==='pending'?'На проверке':status==='rejected'?'Отклонено · Повторить':c.picture?'Заменить изображение':'Добавить изображение'}</button></article>`;
    }).join('');
    $('moderation').hidden=!state.admin;
    const reasons=new Map([...$('queue').querySelectorAll('input')].map(el=>[el.id,el.value]));
    $('queue').innerHTML=state.queue.map(({id,card})=>`<article>${art({picture:id})}${label(cards[card])}<button data-action="approve/${id}">Одобрить</button><input id="reason-${id}" maxlength="240" placeholder="Причина отказа" aria-label="Причина отказа"><button data-action="reject/${id}">Отклонить</button></article>`).join('')||'Нет новых заявок.';
    for(const input of $('queue').querySelectorAll('input')) input.value=reasons.get(input.id)||'';
  }
  tick();
}
let timer;
function notify(text){
  clearTimeout(timer);
  $('status').textContent=text;
  timer=setTimeout(()=>$('status').textContent='',5000);
}
async function request(action,body){
  if(busy) return;
  busy=true;
  if(action!=='state') $('roll').disabled=$('claim').disabled=true;
  try{
    const response=await fetch('/'+action,{method:'POST',body:body instanceof Uint8Array?body:JSON.stringify(body),headers:{'X-Game':'1','X-Period':String(state?.period),'X-Revision':String(state?.revision)},signal:AbortSignal.timeout(20000)});
    const next=await response.json();
    if(!response.ok && response.status!==409){
      if(next.message) return notify(next.message);
      throw Error();
    }
    if(state?.player!==next.player || state?.period!==next.period || next.rolls.length!==state.rolls.length) index=next.rolls.length-1;
    const decisions=state?.player===next.player?state.submissions.filter(s=>s.status==='pending'&&!next.submissions.some(n=>n.card===s.card&&n.status==='pending')):[];
    if(next.catalog) cards=next.catalog;
    state=next;
    offset=state.now-Date.now();
    if(state.error) notify(state.error);
    else if(action.startsWith('claim')){
      notify('♥ Карта добавлена в коллекцию');
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
        $('card').animate([{transform:'scale(1)'},{transform:'scale(1.08)',filter:'brightness(1.5)'},{transform:'scale(1)'}],550);
      }
    }
    else if(action.startsWith('upload/')) notify('Изображение отправлено на проверку');
    else if(action==='chat') $('message').value='';
    else if(decisions.length) notify('Результат проверки в коллекции: '+decisions.map(s=>cards[s.card].name).join(', '));
    else if(['login','register','logout'].includes(action)){
      $('auth').reset(); $('talk').reset();
      notify(state.registered?'Добро пожаловать, '+state.player+'!':'Ты вышел из аккаунта');
    }
  }catch{
    notify('Нет ответа сервера. Повторное подключение автоматически.');
    state=null;
    $('online').textContent='Нет связи';
    $('roll').disabled=$('claim').disabled=true;
  }finally{
    lastUpdate=Date.now();
    busy=false;
    if(state) render();
  }
}
$('history').onclick=e=>{
  const slot=e.target.closest('[data-slot]');
  if(slot && !busy){index=Number(slot.dataset.slot); render();}
};
$('roll').onclick=()=>request('roll');
$('claim').onclick=()=>request('claim/'+index);
document.addEventListener('click',e=>{
  const btn=e.target.closest('[data-like]');
  if(!btn||!state) return;
  if(!state.registered) return notify('Войди в аккаунт, чтобы ставить лайки.');
  const id=Number(btn.dataset.like);
  request((state.liked.includes(id)?'unlike/':'like/')+id);
});
$('auth').onsubmit=e=>{
  e.preventDefault();
  request(e.submitter.value,{name:$('nickname').value,password:$('password').value});
};
$('logout').onclick=()=>request('logout');
$('talk').onsubmit=e=>{e.preventDefault();request('chat',{text:$('message').value});};
$('catalogGrid').onclick=e=>{
  const btn=e.target.closest('[data-wish]');
  if(btn) request('wish/'+btn.dataset.wish);
};
const tabs=document.querySelectorAll('[data-tab]');
$('search').oninput=()=>{page=0;if(state) renderClub();};
$('prev').onclick=()=>{if(state && page){page--;renderClub();}};
$('next').onclick=()=>{if(state){page++;renderClub();}};
$('queue').onclick=e=>{
  const action=e.target.dataset.action;
  if(!action) return;
  if(action.startsWith('approve/')) return request(action);
  const field=e.target.closest('article').querySelector('input');
  const reason=field.value.trim();
  if(!reason){field.focus();return notify('Укажи причину отказа для владельца.');}
  request(action,{reason});
};
$('grid').onclick=e=>{
  if(!e.target.hasAttribute('data-edit')) return;
  editing=Number(e.target.dataset.edit);
  $('editing').textContent=cards[editing].name;
  $('file').value='';$('submitImage').disabled=true;
  $('preview').getContext('2d').clearRect(0,0,480,660);
  $('editor').showModal();
};
$('cancel').onclick=()=>$('editor').close();
$('file').onchange=async()=>{
  $('submitImage').disabled=true;
  const file=$('file').files[0];
  if(!file) return;
  if(file.size>8*1024*1024 || !['image/jpeg','image/webp','image/png'].includes(file.type)) return alert('Выбери JPG, PNG или WebP до 8 МБ.');
  try{
    const img=await createImageBitmap(file);
    if(file!==$('file').files[0]){img.close();return;}
    const ctx=$('preview').getContext('2d'),scale=Math.max(480/img.width,660/img.height);
    ctx.fillStyle='#16132b';ctx.fillRect(0,0,480,660);
    ctx.drawImage(img,(480-img.width*scale)/2,(660-img.height*scale)/2,img.width*scale,img.height*scale);
    img.close();$('submitImage').disabled=false;
  }catch{alert('Не удалось прочитать изображение.');}
};
$('submitImage').onclick=()=>{
  if(busy) return;
  const rgba=$('preview').getContext('2d').getImageData(0,0,480,660).data;
  const rgb=new Uint8Array(480*660*3);
  for(let i=0,j=0;i<rgba.length;i++) if(i%4!==3) rgb[j++]=rgba[i];
  $('editor').close();request('upload/'+editing,rgb);
};
for(const tab of tabs) tab.onclick=()=>{
  for(const button of tabs){
    $(button.dataset.tab).hidden=button!==tab;
    button.classList.toggle('active',button===tab);
  }
  if(tab.dataset.tab==='club'){
    $('messages').scrollTop=$('messages').scrollHeight;
    request('state');
  }
};
setInterval(tick,500);
request('state');