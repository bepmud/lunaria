const $=id=>document.getElementById(id);
const key=location.hash.slice(1);
let kind='mal',draft,page=0;
const selected=new Set(), parents=new Map();
function selectAll(on){
  selected.clear();
  if(on) draft.plan.forEach((row,i)=>{if(row.action!=='skip') selected.add(i);});
  display();
}
function refreshSelection(){
  $('count').textContent=`Выбрано: ${selected.size}`;
  $('apply').disabled=!selected.size;
  for(const box of $('rows').querySelectorAll('input')) box.checked=selected.has(Number(box.value));
}
const actions={add:'Новая карта',extend:'+ Тайтл',skip:'Повтор'};
function reset(){
  draft=null;
  $('review').hidden=true;
  $('notice').textContent='До подтверждения база не изменится.';
}
function select(value){
  reset();kind=value;
  $('mal').hidden=kind!=='mal';$('local').hidden=kind==='mal';
  $('titleLabel').hidden=kind!=='json';
  $('file').value='';$('file').accept=kind==='json'?'.json':'.tsv,.txt';
  $('help').textContent=kind==='json'?'Ответ Jikan /anime/{id}/characters. Укажи название вручную.':'UTF-8 без заголовка: ID, имя, тайтл. Разделитель — табуляция. Старый столбец ранга игнорируется.';
  for(const btn of document.querySelectorAll('[data-kind]')) btn.classList.toggle('active',btn.dataset.kind===kind);
}
function display(){
  const pages=Math.ceil(draft.plan.length/50);
  $('page').textContent=`${page+1} / ${pages}`;
  $('back').disabled=page===0;$('forward').disabled=page===pages-1;
  $('rows').replaceChildren(...draft.plan.slice(page*50,page*50+50).map((row,offset)=>{
    const tr=document.createElement('tr');
    const i=page*50+offset;
    const box=document.createElement('input');
    box.type='checkbox';box.value=i;box.disabled=row.action==='skip';
    box.setAttribute('aria-label',`${row.name} · ${row.title}`);
    box.onchange=()=>{
      if(box.checked){
        selected.add(i);
        if(parents.has(row.source)) selected.add(parents.get(row.source));
      }else{
        selected.delete(i);
        if(row.action==='add') for(const other of selected) if(draft.plan[other].source===row.source) selected.delete(other);
      }
      refreshSelection();
    };
    tr.insertCell().append(box);
    for(const value of [actions[row.action],row.source,row.name,row.title,row.rank]) tr.insertCell().textContent=value;
    return tr;
  }));
  refreshSelection();
}
async function post(path,input){
  const res=await fetch('/'+path,{method:'POST',headers:{'X-Import':key},body:JSON.stringify(input)});
  const result=await res.json();
  if(!res.ok) throw Error(result.error||'Не удалось выполнить запрос.');
  return result;
}
async function showRanks(change){
  if($('rankList').inert) return;
  $('rankList').inert=true;
  try{
    const saved=change?await post('rank',change):null;
    const {items,ranks}=await post('rarity',{query:$('term').value});
    $('rankNotice').textContent=(saved?`Сохранено: ${saved.name} — ${saved.rarity}. `:'')+(items.length===50?'Первые 50 результатов. Уточни запрос.':`Найдено: ${items.length}`);
    $('rankList').replaceChildren(...items.map(card=>{
      const entry=document.createElement('details'),row=document.createElement('form'),info=document.createElement('summary');
      info.textContent=`№ ${card.id+1} · ${card.name} · ${card.title} · ♥ ${card.likes} · ${ranks[card.rank]} · ${card.holder?'Владелец: '+card.holder:'Без владельца'}${card.paused?' · Пауза':''}`;
      const field=(caption,value)=>{
        const label=document.createElement('label'),input=document.createElement('input');
        input.value=value;input.required=true;
        label.append(caption,input);row.append(label);
        return input;
      };
      const name=field('Имя персонажа',card.name);name.maxLength=300;
      const title=field('Тайтлы (разделитель « · »)',card.title);
      const paused=document.createElement('input'),toggle=document.createElement('label');
      paused.type='checkbox';paused.checked=!!card.paused;
      toggle.append(paused,' Временно исключить из пула');
      const select=document.createElement('select');
      select.setAttribute('aria-label','Редкость: '+card.name);
      select.add(new Option('Авто · '+ranks[card.automatic],''));
      ranks.forEach((name,i)=>select.add(new Option(name,String(i))));
      select.value=card.manualRank??'';
      const save=document.createElement('button');save.textContent='Сохранить';
      row.append(toggle,select,save);entry.append(info,row);
      row.onsubmit=e=>{
        e.preventDefault();
        const original={name:card.name,title:card.title,paused:card.paused,manualRank:card.manualRank};
        const edit={name:name.value,title:title.value,paused:paused.checked,original};
        showRanks({id:card.id,rank:select.value===''?null:Number(select.value),edit});
      };
      return entry;
    }));
  }catch(e){$('rankNotice').textContent=e.message;}
  finally{$('rankList').inert=false;}
}
$('rarity').ontoggle=()=>{if($('rarity').open) showRanks();};
$('lookup').onsubmit=e=>{e.preventDefault();showRanks();};
async function run(task){
  if($('source').disabled) return;
  $('source').disabled=true;$('review').inert=true;$('apply').disabled=true;$('cancel').disabled=true;
  $('notice').textContent='Обрабатываем данные…';
  try{await task();}
  catch(e){reset();$('notice').textContent=e.message==='fetch failed'||e.message==='Failed to fetch'?'Нет связи. Проверь подключение или используй файл.':e.message;}
  finally{$('source').disabled=false;$('review').inert=false;$('cancel').disabled=false;}
}
for(const btn of document.querySelectorAll('[data-kind]')) btn.onclick=()=>select(btn.dataset.kind);
for(const id of ['ids','file','title']) $(id).oninput=reset;
$('find').onsubmit=e=>{
  e.preventDefault();reset();$('results').replaceChildren();
  run(async()=>{
    const {items}=await post('search',{query:$('query').value});
    $('notice').textContent=items.length?'Нажми на тайтл, чтобы добавить ID в список.':'Ничего не найдено.';
    for(const item of items){
      const button=document.createElement('button');
      button.textContent=`+ ${item.title} · ${item.year||'—'} · #${item.id}`;
      button.onclick=()=>{
        reset();
        const ids=new Set($('ids').value.split(/[\s,;]+/).filter(Boolean));
        ids.add(String(item.id));$('ids').value=[...ids].join(' ');
      };
      $('results').append(button);
    }
  });
};
$('previewBtn').onclick=()=>run(async()=>{
  $('review').hidden=true;
  const input={kind,ids:$('ids').value,title:$('title').value};
  if(kind!=='mal'){
    const file=$('file').files[0];
    if(!file||file.size>8*1024*1024) throw Error('Выбери файл до 8 МБ.');
    input.text=await file.text();
  }
  draft=await post('preview',input);page=0;
  const counts={add:0,extend:0,skip:0};
  parents.clear();
  draft.plan.forEach((row,i)=>{
    counts[row.action]++;
    if(row.action==='add') parents.set(row.source,i);
  });
  $('totals').textContent=`Новых карт: ${counts.add} · Дополнений: ${counts.extend} · Повторов: ${counts.skip}`;
  $('review').hidden=false;selectAll(true);
  $('notice').textContent=$('apply').disabled?'Всё уже есть в каталоге.':'Выбор действует на всех страницах. Дополнительный тайтл новой карты требует её основной строки.';
});
$('all').onclick=()=>selectAll(true);
$('none').onclick=()=>selectAll(false);
$('back').onclick=()=>{page--;display();};
$('forward').onclick=()=>{page++;display();};
$('cancel').onclick=reset;
$('apply').onclick=()=>run(async()=>{
  const result=await post('apply',{id:draft.id,selected:[...selected]});
  reset();
  $('notice').textContent=`Готово. Новых карт: ${result.added}. Добавлено связей с тайтлами: ${result.extended}.`;
});