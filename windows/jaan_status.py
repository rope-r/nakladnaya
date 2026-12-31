"""Self-contained pages served over the local network, including offline."""
import json


def status_page(action=None):
    if action not in (None, '/print', '/save-excel'):
        raise ValueError('Unsupported action')
    return PAGE.replace('ACTION_JSON', json.dumps(action))


PAGE = r'''<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>JAAN Print</title>
<style>
:root{color-scheme:light dark;--paper:#f3f6fa;--card:white;--line:#dce4ef;--ink:#112840;--muted:#52647b;--blue:#1474d8;--ok:#12845d;--err:#c4393d}
@media(prefers-color-scheme:dark){
  :root{--paper:#0e1826;--card:#18293c;--line:#33475e;--ink:#f3f7fc;--muted:#b1c2d6;--blue:#6cb6ff;--ok:#149865;--err:#da484b}
}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;
  padding:max(24px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom));
  font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  background:var(--paper);color:var(--ink)}
main{width:min(100%,410px);min-width:0;padding:26px 22px 22px;text-align:center;
  background:var(--card);border:1px solid var(--line);border-radius:26px;box-shadow:0 12px 40px #102a4a0a}
small{font-size:12px;letter-spacing:.16em;font-weight:700;color:var(--muted)}
h1{font-size:clamp(22px,6vw,27px);line-height:1.16;letter-spacing:-.025em;margin:0;text-wrap:balance}
p{min-height:2.9em;font-size:15px;margin:10px auto 22px;color:var(--muted);max-width:320px;overflow-wrap:anywhere}
dl{font-size:14px;display:grid;grid-template-columns:auto minmax(0,1fr);margin:0 0 16px;gap:12px;text-align:left;border-top:1px solid var(--line);padding-top:18px}
dt{color:var(--muted)}dd{margin:0;font-weight:600;overflow-wrap:anywhere;text-align:right}
[hidden]{display:none}
button{border:none;background:#102a4a;color:white;font:inherit;font-weight:600;min-height:48px;
  padding:12px;border-radius:15px;width:100%;touch-action:manipulation}
button:active{opacity:.8}button:disabled{opacity:.55}
@media(prefers-color-scheme:dark){button{background:#265e9d}}
#mark{width:96px;height:96px;margin:28px auto 24px;display:block;stroke-width:6;stroke-linecap:round;
  stroke-linejoin:round;fill:none;stroke:var(--line)}
#ring{stroke:var(--blue);stroke-dasharray:100;stroke-dashoffset:30;fill:transparent}
#ring{transform-origin:50% 50%;animation:spin 1s linear infinite paused}
#mark.wait #ring{animation-play-state:running}
#mark.ok #ring,#mark.fail #ring{stroke-dashoffset:0;stroke:var(--ok);fill:var(--ok);
  transition:stroke-dashoffset .24s ease-out,stroke .22s .1s,fill .23s .2s}
#mark.fail #ring{fill:var(--err);stroke:var(--err)}
#mark path{stroke:white;stroke-width:7;stroke-dasharray:100;stroke-dashoffset:100;opacity:0}
#mark.ok #tick,#mark.fail #cross{opacity:1;stroke-dashoffset:0;transition:stroke-dashoffset .26s .39s ease-out,opacity .08s .38s}
@keyframes spin{from{transform:rotate(-90deg)}to{transform:rotate(270deg)}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
</head>
<body>
<main>
  <small>JAAN PRINT</small>
  <svg id="mark" class="wait" viewBox="0 0 100 100" aria-hidden="true">
    <circle cx="50" cy="50" r="44"/>
    <circle id="ring" cx="50" cy="50" r="44" pathLength="100"/>
    <path id="tick" pathLength="100" d="M29 51L44 65L72 35"/>
    <path id="cross" pathLength="100" d="M35 35L65 65 M65 35L35 65"/>
  </svg>
  <section role="status" aria-atomic="true"><h1 id="status">Подключение…</h1><p id="detail"></p></section>
  <dl id="info" hidden><dt>Принтер</dt><dd id="printer">—</dd><dt>Сервер</dt><dd id="address"></dd><dt>Версия</dt><dd id="version">—</dd></dl>
  <button id="refresh" hidden>Проверить ещё раз</button>
  <button id="close" hidden>Закрыть</button>
</main>
<script>
const action=ACTION_JSON,$=id=>document.getElementById(id);
function show(state,title,detail=''){
  $('status').textContent=title;
  $('detail').textContent=detail;
  $('mark').setAttribute('class',state);
}
async function check(manual){
  if($('refresh').disabled)return;
  $('refresh').disabled=true;
  if(manual)show('wait','Проверяем связь…');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);
  try{
    const response=await fetch('/health',{cache:'no-store',signal:controller.signal});
    const data=await response.json();
    if(!response.ok||data.server_ready!==true)throw Error();
    $('version').textContent=data.version||'—';
    $('printer').textContent=data.printer||'Не выбран';
    if(data.printer_ready===true)show('ok','Связь с сервером есть','Принтер выбран в Windows.');
    else show('fail','Проверьте принтер',data.printer_error||'Откройте настройки принтеров на компьютере.');
  }catch{
    $('version').textContent=$('printer').textContent='—';
    show('fail','Нет связи с сервером','Проверьте сеть и запуск JAAN Print Server на компьютере.');
  }finally{clearTimeout(timer);$('refresh').disabled=false}
}
async function submit(){
  const raw=new URLSearchParams(location.hash.slice(1)).get('data')||'';
  history.replaceState(null,'',location.pathname);
  const excel=action==='/save-excel';
  let packet;
  try{
    if(!raw||raw.length>3000000)throw Error();
    const text=raw.replace(/-/g,'+').replace(/_/g,'/');
    const bytes=Uint8Array.from(atob(text+'='.repeat((4-text.length%4)%4)),c=>c.charCodeAt(0));
    packet=JSON.parse(new TextDecoder().decode(bytes));
    if(packet.format!=='jaan-print-secure-v1')throw Error();
  }catch{
    show('fail','Нет задания','Откройте документ из накладной.');
    return;
  }
  show('wait',excel?'Сохраняем Excel…':'Передаём на печать…','Ждём ответа компьютера.');
  const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),120000);
  try{
    const response=await fetch(action,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(packet),cache:'no-store',signal:ac.signal});
    const result=await response.json();
    if(!response.ok||result.ok!==true){
      show('fail','Задание не подтверждено',result.error||'Проверьте состояние задания на компьютере.');
      return;
    }
    show('ok',excel?'Excel сохранён':'Отправлено на печать',excel?'Документ сохранён в папке received.':result.printer||'');
  }catch{
    show('fail','Нет подтверждения',excel?'Проверьте папку received на компьютере.':'Перед повтором проверьте очередь печати на компьютере.');
  }finally{clearTimeout(timer)}
}
if(action){
  $('close').hidden=false;
  $('close').disabled=true;
  $('close').onclick=()=>window.close();
  submit().finally(()=>$('close').disabled=false);
}else{
  $('address').textContent=location.host;
  $('info').hidden=$('refresh').hidden=false;
  $('refresh').onclick=()=>check(true);
  check(true);
  setInterval(()=>{if(!document.hidden)check(false)},10000);
}
</script>
</body></html>'''
