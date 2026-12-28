export const ranks=['Обычная','Необычная','Редкая','Эпическая','Легендарная','Мифическая'];
export const colors=['#bccadf','#6be1bd','#72beff','#c399ff','#ffcc75','#ff839f'];
export const cards = [
  ['Иней',0,0,205,'Хранит первый снег в тени сосновых ветвей.'],
  ['Дымка',0,1,252,'Прячет тропы в серебристом тумане.'],
  ['Вереск',0,2,325,'Узнаёт путников по звуку их шагов.'],
  ['Тихоня',0,3,174,'Собирает эхо уснувших городов.'],
  ['Клевер',1,2,145,'Находит удачу даже под толщей льда.'],
  ['Руна',1,0,27,'Читает предсказания в узорах на камнях.'],
  ['Сирин',1,3,193,'Встречает рассвет над затопленной башней.'],
  ['Вега',2,1,215,'Ведёт заблудшие корабли по звёздной реке.'],
  ['Астер',2,2,277,'Зажигает фонари на границе миров.'],
  ['Нокта',3,0,264,'Охраняет врата между сном и явью.'],
  ['Мираж',3,3,314,'Меняет местами звёзды и их отражения.'],
  ['Солярис',4,0,38,'Несёт в сердце искру первого солнца.'],
  ['Элион',4,1,12,'Пробуждает древние созвездия.'],
  ['Затмение',5,1,343,'Лишь раз в тысячу лет выходит из тени луны.']
].map(([name,rank,kind,hue,lore],id)=>({id,name,rank,kind,hue,lore}));

// Mirrored facets form four animal spirits: fox, cat, hare and owl.
export function art({id,kind,hue}) {
  const ink='#100d26', gold='#ffe6ad';
  const tone=(l,d=0)=>`hsl(${hue+d} 61% ${l}%)`;
  const path=(d,fill)=>`<path d="${d}" fill="${fill}"/>`;
  const mirror=s=>s+`<g transform="translate(320 0) scale(-1 1)">${s}</g>`;
  const star=(x,y,r)=>`<path transform="translate(${x} ${y}) scale(${r})" fill="${gold}" d="M0 -1 Q.07 -.08 .68 0 Q.07 .08 0 1 Q-.07 .08 -.68 0 Q-.07 -.08 0 -1"/>`;
  const ear=['M116 178 L32 81 Q26 159 74 213','M130 175 L49 95 L58 208','M130 178 Q118 47 66 36 Q46 105 91 192','M150 180 L37 134 L79 224'][kind];
  const face=mirror(path(ear,ink)+`<g transform="translate(28 44) scale(.77)">${path(ear,tone(49,23))}</g>`+
    path('M160 141 L113 151 L72 184 L55 233 L77 222 L48 266 L79 260 L62 284 L160 325Z',ink)+
    path('M160 149 L110 165 L80 202 L128 189 L160 225Z',tone(34))+
    path('M160 149 L110 165 L160 176Z',tone(66))+
    path('M160 290 L122 253 L78 231 L91 259 L67 265 L110 282 L92 290 L160 323Z',tone(72,12))+
    path('M160 290 L122 253 L98 250 L160 311Z','#fff1de')+
    (kind===3?`<circle cx="113" cy="223" r="29" fill="${gold}"/><circle cx="113" cy="223" r="20" fill="${ink}"/><circle cx="120" cy="215" r="6" fill="white"/>`:
    path('M84 206 Q128 212 141 240 Q105 243 84 206',gold)+path('M111 214 L122 220 L120 236Z',ink))+
    path('M160 211 L150 247 L160 273Z',tone(42))+
    path('M75 252 L91 307 L78 357 L112 330 L160 390 L160 321Z',tone(28))+
    path('M75 252 L91 307 L78 357 L100 308Z',tone(57)));
  return `<svg viewBox="0 0 320 440" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <rect width="320" height="440" fill="${ink}"/>
    ${Array.from({length:32},(_,i)=>`<circle cx="160" cy="194" r="${248-i*5}" fill="${tone(11+i*1.6)}"/>`).join('')}
    <circle cx="160" cy="184" r="116" fill="${gold}"/><circle cx="160" cy="184" r="126" fill="none" stroke="${gold}"/>
    ${Array.from({length:57},(_,i)=>star((i*97+id*31)%320,(i*i*13+id*7)%416,1+i%5)).join('')}
    ${mirror(path('M0 203 L34 288 L27 244 L60 325 L92 303 L160 367 V440 H0Z',tone(24))+path('M0 270 L50 368 L41 324 L160 414 V440 H0Z',ink))}
    ${face}${path(kind===3?'M145 254 H175 L160 294Z':'M146 270 H174 L160 283Z',kind===3?gold:ink)}
    ${star(160,185,22)}${star(160,98,21)}${star(160,361,19)}
    <g stroke="${gold}" fill="none"><rect x="10" y="10" width="300" height="420" rx="13"/><path d="M10 58 L58 10 M262 10 L310 58 M10 382 L58 430 M262 430 L310 382"/></g>
    ${star(34,34,10)}${star(286,34,10)}${star(160,410,11)}</svg>`;
}