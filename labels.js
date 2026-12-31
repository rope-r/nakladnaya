// Local Code 128 labels. Files must be ready before the Web Share button is tapped.
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const settingsKey='jaan-label-sizes-v1';
  const defaults={thermal:{width:58,height:60,parts:2,dpi:203},sheet:{width:58,height:30,gap:2,margin:8}};
  const sizes=JSON.parse(JSON.stringify(defaults));
  try{
    const saved=JSON.parse(localStorage.getItem(settingsKey));
    for(const mode of Object.keys(sizes))for(const k of Object.keys(sizes[mode])){
      if(Number.isFinite(saved?.[mode]?.[k]))sizes[mode][k]=saved[mode][k];
    }
  }catch{}
  const dialog=document.createElement('dialog');
  dialog.className='j-dialog';
  dialog.id='labelDialog';
  dialog.innerHTML=`<div class="j-heading"><h2>Этикетки</h2><button class="j-close" id="labelClose">Закрыть</button></div>
    <div class="j-pad">
    <div class="j-tabs" id="labelModes"><button data-mode="thermal">Термопринтер</button><button data-mode="sheet">Лист А4</button></div>
    <div class="j-pair">
    <label>Ширина, мм<input id="labelWidth" inputmode="decimal"></label>
    <label>Высота, мм<input id="labelHeight" inputmode="decimal"></label></div>
    <div id="thermalOptions" class="j-pair">
    <label>На этикетке<select id="labelParts"><option value="2">Два товара</option><option value="1">Один товар</option></select></label>
    <label>Разрешение<select id="labelDpi"><option>203</option><option>300</option></select></label></div>
    <div id="sheetOptions" class="j-pair">
    <label>Поля, мм<input id="labelMargin" inputmode="decimal"></label>
    <label>Зазор, мм<input id="labelGap" inputmode="decimal"></label>
    <label>Копий<input id="labelCopies" inputmode="numeric" value="1"></label>
    <label>С ячейки №<input id="labelStart" inputmode="numeric" value="1"></label></div>
    <div id="labelPickers">${[0,1].map(i=>`<div class="label-pick" id="lp${i}">
      <div class="j-between"><strong>${i?'Нижняя половина':'Товар и вариант'}</strong>
      ${i?'<button class="j-link" id="labelRepeat">Как сверху</button>':''}</div>
      <input type="search" id="lpSearch${i}" placeholder="Поиск по названию или артикулу" aria-label="Поиск товара ${i+1}">
      <select id="lpItem${i}" aria-label="Товар и цвет ${i+1}"></select>
      <div class="j-inline"><input id="lpCode${i}" placeholder="Штрихкод" aria-label="Код ${i+1}" autocapitalize="off" spellcheck="false">
      <button id="lpScan${i}" aria-label="Считать код ${i+1}">Камера</button>
      <button id="lpNew${i}">Создать</button></div></div>`).join('')}</div>
    <label>Цена<select id="labelPrice"><option value="">Без цены</option><option value="retailPrice">Розничная</option><option value="wholesalePrice">Оптовая</option></select></label>
    <button class="primary" id="labelBind" hidden>Сохранить коды товаров</button>
    <p class="j-help" id="labelInfo" role="status"></p>
    <div id="labelProof"><canvas id="labelImage"></canvas></div>
    <div id="labelPrinter">
      <button class="primary" id="labelPrint">Открыть PDF для 4Barcode</button>
      <p class="j-help" id="labelPrintHint"></p>
    </div>
    <p class="j-help" id="labelHint"></p>
    <div class="j-pair"><button id="labelShare" class="secondary">Поделиться PDF</button><button id="labelAlt" class="secondary">Поделиться PNG</button></div>
    <button id="labelDownload" class="j-link">Скачать PDF</button></div>`;
  document.body.append(dialog);
  const message=text=>$('labelInfo').textContent=text;
  let mode='thermal',entries=[],files=null,seq=0,timer,mirror=true;
  const el=(key,i)=>$('lp'+key+i);
  const selected=i=>el('Item',i).value===''?null:entries[Number(el('Item',i).value)];
  const parts=()=>mode==='thermal'?Number($('labelParts').value):1;
  function showMode(next){
    mode=next;
    const cfg=sizes[mode];
    for(const [k,v] of Object.entries(cfg))$('label'+k[0].toUpperCase()+k.slice(1)).value=v;
    $('thermalOptions').hidden=mode!=='thermal';
    $('labelPrinter').hidden=mode!=='thermal';
    $('labelShare').classList.toggle('primary',mode==='sheet');
    $('sheetOptions').hidden=mode==='thermal';
    $('labelAlt').textContent=mode==='thermal'?'Поделиться PNG':'Печать А4 через JAAN';
    for(const button of $('labelModes').children)button.classList.toggle('active',button.dataset.mode===mode);
    changed();
  }
  function fill(i,entry){
    const select=el('Item',i),q=searchText(el('Search',i).value);
    const matches=entries.filter(e=>!q||e.key.includes(q));
    select.replaceChildren(...matches.map(e=>new Option(e.title,String(e.index))));
    if(entry&&matches.includes(entry))select.value=String(entry.index);
    if(!matches.length)select.add(new Option('Ничего не найдено','-1'));
    resetCode(i);
  }
  function resetCode(i){
    const e=selected(i),other=1-i;
    const pending=el('Item',i).dataset.pending;
    el('Code',i).value=pending||(e?(e===selected(other)?el('Code',other).value:e.v.barcode||''):'');
    if(!i&&mirror){
      el('Item',1).value=e?String(e.index):'';
      el('Code',1).value=el('Code',0).value;
    }
  }
  function code(i){return el('Code',i).value.trim()}
  function syncCode(i){
    if(selected(i)===selected(1-i))el('Code',1-i).value=code(i);
    changed();
  }
  function makeCode(i){
    if(!selected(i))return;
    const used=new Set([...entries.map(x=>x.v.barcode),code(0),code(1)]);
    let id;
    do{id='2'+String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000000).padStart(9,'0')}while(used.has(id));
    el('Code',i).value=id;
    syncCode(i);
  }
  function open(productId,variantId,pendingCode){
    entries=[];
    for(const p of warehouse)for(const v of p.variants){
      const title=[p.name,p.sku,v.color].filter(Boolean).join(' · ');
      entries.push({p,v,title,key:searchText(title+' '+(v.barcode||'')),index:entries.length});
    }
    const start=entries.find(x=>x.p.id===productId&&(!variantId||x.v.id===variantId))||entries[0];
    if(!start)return toast('Сначала добавьте товар с вариантом');
    for(let i=0;i<2;i++){
      el('Search',i).value='';
      el('Item',i).replaceChildren();
      el('Code',i).value='';
    }
    mirror=true;
    delete el('Item',0).dataset.pending;
    fill(0,start);
    el('Code',0).value=start.v.barcode||'';
    fill(1,start);
    $('labelPrice').value='';
    $('labelCopies').value=$('labelStart').value='1';
    dialog.showModal();
    dialog.scrollTop=0;
    showMode('thermal');
    if(pendingCode){
      $('labelParts').value='1';
      el('Code',0).value=pendingCode;
      el('Item',0).value=el('Item',1).value='';
      el('Item',0).dataset.pending=pendingCode;
      changed();
    }else{
      if(!code(0))makeCode(0);
    }
  }
  function selection(){
    const edits=new Map();
    const rows=Array.from({length:parts()},(_,i)=>{
      const e=selected(i);
      if(!e)throw Error('Выберите товар для каждой части.');
      if(variantById(productById(e.p.id),e.v.id)!==e.v)throw Error('Склад обновился. Откройте этикетки заново.');
      if(!code(i))throw Error('Введите код, считайте с упаковки или нажмите «Создать».');
      if(!/^[\x20-\x7e]{1,48}$/.test(code(i)))throw Error('Для Code 128 нужны цифры или латинские символы, до 48 знаков.');
      edits.set(e.v,code(i));
      return {...e,code:code(i)};
    });
    for(const [v,c] of edits){
      if(warehouse.some(p=>p.variants.some(w=>w!==v&&(edits.get(w)||w.barcode)===c)))throw Error('Такой код уже принадлежит другому варианту.');
    }
    return rows;
  }
  function saveCodes(){
    try{
      const changes=new Map(selection().filter(e=>e.code!==e.v.barcode).map(e=>[e.v,e.code]));
      if([...changes.keys()].some(v=>v.barcode)&&!confirm('Заменить штрихкод? Старые этикетки этого варианта перестанут работать.'))return;
      const before=new Map([...changes.keys()].map(v=>[v,v.barcode]));
      for(const [v,c] of changes)v.barcode=c;
      if(!saveWarehouse()){
        for(const [v,c] of before)v.barcode=c;
        throw Error('Записать штрихкоды не удалось.');
      }
      delete el('Item',0).dataset.pending;
      for(const row of entries)row.key=searchText(row.title+' '+(row.v.barcode||''));
      if(isPanelOpen('warehouseModal'))renderActiveWarehouseTab();
      changed();
    }catch(error){message(error.message)}
  }
  function field(id,min,max,integer=false){
    const v=parseStrictNumber($('label'+id).value);
    if(v===null||v<min||v>max||(integer&&!Number.isInteger(v)))throw Error($('label'+id).parentNode.firstChild.textContent+' — от '+min+' до '+max+(integer?', целое число':''));
    return v;
  }
  function geometry(){
    const thermal=mode==='thermal',dpi=thermal?Number($('labelDpi').value):300;
    const width=field('Width',20,thermal?150:210),height=field('Height',15,thermal?220:297);
    if(height/parts()<15)throw Error('Высота каждой половины должна быть не меньше 15 мм.');
    const cfg={width,height,dpi,parts:parts(),thermal};
    if(!thermal){
      const gap=field('Gap',0,30),margin=field('Margin',0,50);
      const cols=Math.floor((210-2*margin+gap+1e-8)/(width+gap)),rows=Math.floor((297-2*margin+gap+1e-8)/(height+gap));
      if(cols<1||rows<1)throw Error('Этикетка не помещается на А4 с такими полями.');
      const start=field('Start',1,cols*rows,true)-1,copies=field('Copies',1,1000,true);
      Object.assign(cfg,{gap,margin,cols,rows,start,copies,pages:Math.ceil((start+copies)/(cols*rows))});
      if(cfg.pages>50)throw Error('Разделите тираж на части до 50 страниц.');
    }
    return cfg;
  }
  function draw(rows,cfg){
    const canvas=$('labelImage'),scale=cfg.dpi/25.4,px=n=>Math.round(n*scale);
    canvas.width=px(cfg.width);canvas.height=px(cfg.height);
    const ctx=canvas.getContext('2d'),w=canvas.width,h=Math.floor(canvas.height/rows.length);
    ctx.fillStyle='white';ctx.fillRect(0,0,w,canvas.height);
    ctx.fillStyle='black';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.imageSmoothingEnabled=false;
    const price=$('labelPrice').value;
    function line(text,y,size,bold=false){
      ctx.font=(bold?'bold ':'')+Math.round(size)+'px JAAN-Catalog, Arial, sans-serif';
      ctx.fillText(text,w/2,y,w-px(3));
    }
    for(const [i,{p,v,code}] of rows.entries()){
      const bars=document.createElement('canvas');
      JsBarcode(bars,code,{format:'CODE128',width:1,height:20,displayValue:false,margin:0});
      const unit=Math.floor((w-px(1))/(bars.width+20));
      if(unit<Math.ceil(scale*0.16))throw Error('Для этого кода нужна более широкая этикетка или более короткий код.');
      ctx.save();ctx.translate(0,i*h);
      const size=Math.min(px(3.8),h*.125);
      const part=[p.sku,isNoColor(v.color)?'':v.color].filter(Boolean).join(' · ');
      line(p.name,h*.115,size,true);
      line(part,h*.255,size*.82);
      const barH=Math.floor(h*(price ? .34 : .46));
      const barW=bars.width*unit;
      ctx.drawImage(bars,Math.floor((w-barW)/2),Math.floor(h*.345),barW,barH);
      line(code,h*(price ? .75 : .885),size*.86);
      if(price)line(p[price]>0?money(p[price])+' BYN':'Цена не указана',h*.89,size,true);
      ctx.restore();
    }
    if(rows.length===2){
      ctx.fillRect(0,h,px(2),1);ctx.fillRect(w-px(2),h,px(2),1);
    }
    return canvas;
  }
  async function generate(run){
    try{
      const rows=selection(),cfg=geometry();
      const bind=rows.some(r=>r.v.barcode!==r.code);
      $('labelBind').hidden=!bind;
      await Promise.all([JaanCataloguePdf.prepareCanvas(),JaanUI.script('vendor/JsBarcode.code128.min.js','JsBarcode')]);
      if(run!==seq)return;
      const canvas=draw(rows,cfg);
      $('labelProof').hidden=false;
      $('labelHint').textContent=cfg.thermal?`В 4Barcode укажите ${cfg.width} × ${cfg.height} мм и масштаб 100 %. ${cfg.parts===2?'Разрежьте по меткам посередине.':''}`:
        `А4 · ${cfg.cols} × ${cfg.rows} ячеек · ${cfg.copies} шт. · листов ${cfg.pages}. Печатайте в масштабе 100 %.`;
      if(bind){message('Проверьте код и сохраните его в карточке товара перед печатью.');return}
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(run!==seq)return;
      if(!png)throw Error('Не удалось создать изображение.');
      const doc=await PDFLib.PDFDocument.create(),img=await doc.embedPng(await png.arrayBuffer()),pt=72/25.4;
      const width=cfg.width*pt,height=cfg.height*pt;
      if(cfg.thermal)doc.addPage([width,height]).drawImage(img,{x:0,y:0,width,height});
      else{
        let page;
        for(let i=cfg.start;i<cfg.start+cfg.copies;i++){
          const cell=i%(cfg.cols*cfg.rows);
          if(!page||!cell)page=doc.addPage([210*pt,297*pt]);
          const x=cfg.margin+cell%cfg.cols*(cfg.width+cfg.gap);
          const top=cfg.margin+Math.floor(cell/cfg.cols)*(cfg.height+cfg.gap);
          page.drawImage(img,{x:x*pt,y:(297-top-cfg.height)*pt,width,height});
        }
      }
      const bytes=await doc.save();
      if(run!==seq)return;
      const name='JAAN_'+(cfg.thermal?cfg.width+'x'+cfg.height:'A4')+'mm';
      files={pdf:new File([bytes],name+'.pdf',{type:'application/pdf'}),png:new File([png],name+'.png',{type:'image/png'}),rows};
      if(cfg.thermal){
        // Safari's document viewer shares a PDF differently from Web Share.
        // Use an inline PDF Blob without a download filename, never a public upload.
        files.url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
        files.combined=!!(JaanUI.iOS&&navigator.canShare&&JaanUI.canShare({url:files.url,files:[files.pdf]}));
        $('labelPrint').textContent=files.combined?'Поделиться для 4Barcode':'Открыть PDF для 4Barcode';
        $('labelPrintHint').textContent=files.combined?'В меню «Поделиться» выберите 4Barcode.':
          'В открытом PDF нажмите «Поделиться» → 4Barcode. Если приложения нет в списке, попробуйте «Поделиться PNG».';
      }
      for(const k of Object.keys(sizes[mode]))sizes[mode][k]=cfg[k];
      safeSet(settingsKey,JSON.stringify(sizes));
      message(cfg.thermal?`PDF · ${cfg.width} × ${cfg.height} мм${cfg.parts===2?' · 2 по '+cfg.width+' × '+cfg.height/2+' мм':''}`:'Образец одной этикетки');
      actions(false);
    }catch(error){if(run===seq)message(error.message||'Ошибка подготовки файла.')}
  }
  function actions(disabled){
    for(const id of ['labelDownload','labelShare','labelAlt','labelPrint'])$(id).disabled=disabled;
  }
  function discard(){
    clearTimeout(timer);
    if(files?.url)URL.revokeObjectURL(files.url);
    files=null;
    actions(true);
    $('labelPrintHint').textContent='';
  }
  function changed(){
    discard();
    $('lp1').hidden=parts()!==2;
    $('lp0').querySelector('strong').textContent=parts()===2?'Верхняя половина':'Товар и вариант';
    $('labelProof').hidden=$('labelBind').hidden=true;
    $('labelHint').textContent='';
    message('Подготовка этикетки…');
    const run=++seq;
    timer=setTimeout(()=>generate(run),150);
  }
  function ready(){
    if(!files)return false;
    if(files.rows.some(({p,v,code})=>productById(p.id)!==p||variantById(p,v.id)!==v||v.barcode!==code)){
      changed();return false;
    }
    return true;
  }
  async function share(kind,url){
    if(!ready())return;
    const current=files;
    actions(true);
    try{await JaanUI.share(current[kind],text=>{if(files===current)message(text)},url)}
    finally{if(files===current)actions(false)}
  }
  $('labelClose').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{seq++;discard();entries=[]});
  $('labelModes').onclick=e=>{if(e.target.dataset.mode)showMode(e.target.dataset.mode)};
  $('labelRepeat').onclick=()=>{mirror=true;el('Search',1).value='';fill(1,selected(0));changed()};
  for(const i of [0,1]){
    el('Search',i).oninput=()=>{if(i)mirror=false;fill(i)};
    el('Item',i).onchange=()=>{if(i)mirror=false;resetCode(i);changed()};
    el('Code',i).oninput=()=>syncCode(i);
    el('New',i).onclick=()=>makeCode(i);
    el('Scan',i).onclick=()=>JaanScan.open('assign',value=>{el('Code',i).value=value;syncCode(i)});
  }
  dialog.oninput=changed;
  $('labelBind').onclick=saveCodes;
  $('labelPrint').onclick=()=>{
    if(!ready()||!files.url)return;
    if(files.combined)return share('pdf',files.url);
    // Keep this synchronous with the tap. WebKit only accepts HTTP(S)
    // URLs in navigator.share, so use the browser's own PDF share button.
    const link=document.createElement('a');
    link.href=files.url;
    link.target='_blank';
    link.rel='noopener noreferrer';
    dialog.append(link);
    link.click();
    link.remove();
  };
  $('labelDownload').onclick=()=>{if(ready())JaanUI.download(files.pdf)};
  $('labelShare').onclick=()=>share('pdf');
  $('labelAlt').onclick=async()=>{
    if(!ready())return;
    if(mode==='thermal')return share('png');
    const file=files.pdf;
    $('labelAlt').disabled=true;
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      let raw='';
      for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
      const pdf=btoa(raw);
      if(pdf.length>1480000)throw Error('Файл слишком большой для сервера. Скачайте PDF.');
      const sent=await sendToPrintServer({format:'jaan-catalogue-pdf-v1',pdf,file_name:file.name},'A4');
      message(sent?'Лист передан на печать.':'Печать не подтверждена. Проверьте подключение к серверу.');
    }catch(e){message(e.message)}
    finally{if(files?.pdf===file)$('labelAlt').disabled=false}
  };
  window.JaanLabels={open};
})();
