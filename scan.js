// Camera frames and imported images stay on the device.
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const dialog=document.createElement('dialog');
  dialog.className='j-dialog';
  dialog.id='scanDialog';
  dialog.innerHTML=`<div class="j-heading"><h2>Сканер</h2><button class="j-close">Готово</button></div>
    <div class="j-pad">
    <select id="scanMode" aria-label="Действие сканера"><option value="sale">Добавлять в накладную</option><option value="lookup">Найти на складе</option><option value="in">Приёмка</option><option value="adjust">Инвентаризация</option></select>
    <div id="cameraBox"><video id="scanVideo" muted playsinline></video><span></span></div>
    <p id="cameraHelp" class="j-help"></p>
    <div class="j-pair"><button class="secondary" id="startVideo">Камера</button>
    <button class="secondary" id="scanPhoto">Из фото</button><input id="scanFile" type="file" accept="image/*" hidden></div>
    <form class="j-inline" id="scanManual"><input id="scanValue" placeholder="Введите штрихкод" aria-label="Штрихкод" autocapitalize="off" autocomplete="off"><button type="submit">Ввести</button></form>
    <div id="scanStatus" role="status" class="j-help"></div>
    <button class="secondary" id="scanAssign" hidden>Привязать к товару</button>
    <button class="primary" id="scanNew" hidden>Создать новый товар</button>
    <button class="primary" id="scanAgain" hidden>Добавить ещё один</button></div>`;
  document.body.append(dialog);
  const video=$('scanVideo'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
  const help=text=>$('cameraHelp').textContent=text;
  const status=text=>$('scanStatus').textContent=text;
  let reader,stream,session=0,timer,callback,last='',absent=0;
  async function decoder(){
    if(!reader){
      await JaanUI.script('vendor/zxing-browser.min.js','ZXingBrowser');
      reader=new ZXingBrowser.BrowserMultiFormatOneDReader();
    }
    return reader;
  }
  function stop(){
    session++;clearTimeout(timer);
    stream?.getTracks().forEach(t=>t.stop());
    stream=null;video.srcObject=null;
    $('cameraBox').hidden=true;
    $('startVideo').textContent='Камера';
  }
  function frame(source,w,h,crop=false){
    const fromH=crop?Math.floor(h*.38):h;
    canvas.width=Math.min(w,1600);
    canvas.height=Math.round(fromH*canvas.width/w);
    ctx.drawImage(source,0,(h-fromH)/2,w,fromH,0,0,canvas.width,canvas.height);
    return reader.decodeFromCanvas(canvas).getText();
  }
  async function start(){
    stop();
    const id=session;
    help('Разрешите камеру или выберите снимок.');
    try{
      const camera=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1600}},audio:false});
      if(session!==id||!dialog.open){camera.getTracks().forEach(t=>t.stop());return}
      stream=camera;
      $('cameraBox').hidden=false;
      $('startVideo').textContent='Остановить';
      video.srcObject=camera;
      await video.play();
      await decoder();
      if(session!==id)return;
      help('Держите полосы вертикально. Для повтора уберите код из кадра и наведите снова.');
      function tick(){
        if(session!==id)return;
        let value;
        if(video.readyState>=2){
          try{value=frame(video,video.videoWidth,video.videoHeight,true)}catch{}
          if(value){
            absent=0;
            if(value!==last){last=value;handle(value)}
          }else if(++absent>=6)last='';
        }
        if(session===id)timer=setTimeout(tick,160);
      }
      tick();
    }catch{
      if(session!==id)return;
      stop();
      help('Камера недоступна. Проверьте разрешение в Safari, выберите фото или введите код.');
    }
  }
  function add(p,v){
    const existing=items.filter(i=>i.productId===p.id&&i.variantId===v.id);
    if(existing.some(i=>!Number.isInteger(parseStrictNumber(i.qty))||parseNum(i.qty)<0))throw Error('Проверьте количество в накладной.');
    if(existing.reduce((n,i)=>n+parseNum(i.qty),0)+1>availableQtyForVariant(p,v))throw Error('Недостаточно товара на складе.');
    const line=existing[0];
    if(line){line.qty=String(parseNum(line.qty)+1);line.packed=false}
    else{
      const color=isNoColor(v.color)?'':v.color;
      const item={id:uid(),productId:p.id,variantId:v.id,sku:p.sku,color,name:p.name+' '+p.sku+(color?' / '+color:''),qty:'1',price:p.wholesalePrice||JaanUI.price(p)?String(JaanUI.price(p)):'',packed:false};
      const index=items.findIndex(i=>!hasInvoiceItemContent(i));
      if(index===-1)items.push(item);else items[index]=item;
    }
    render();
  }
  function handle(raw){
    const code=String(raw).trim();
    $('scanAgain').hidden=$('scanNew').hidden=$('scanAssign').hidden=true;
    if(!/^[\x20-\x7e]{1,48}$/.test(code)){status('Нужен линейный штрихкод до 48 знаков.');return}
    if(callback){const fn=callback;dialog.close();fn(code);return}
    const matches=[];
    for(const p of warehouse)for(const v of p.variants)if(v.barcode===code)matches.push({p,v});
    if(matches.length>1){status('Дубликаты штрихкода. Исправьте их в карточках товаров.');return}
    if(!matches.length){
      stop();
      status('Код '+code+' не найден.');
      $('scanAssign').hidden=!warehouse.length;
      $('scanAssign').onclick=()=>{dialog.close();JaanLabels.open(null,null,code)};
      $('scanNew').hidden=false;
      $('scanNew').onclick=()=>{
        dialog.close();openProductModal();
        $('variantEditor').querySelector('.ve-code').value=code;
      };
      return;
    }
    const {p,v}=matches[0],mode=$('scanMode').value;
    if(mode==='sale'){
      try{add(p,v)}catch(e){status(e.message);return}
      const count=items.filter(i=>i.productId===p.id&&i.variantId===v.id).reduce((n,i)=>n+parseNum(i.qty),0);
      status('✓ '+p.name+' · '+v.color+' · в накладной '+count+' шт.');
      JaanUI.pulse($('scanStatus'),true);
      navigator.vibrate?.(45);
      $('scanAgain').hidden=false;
      $('scanAgain').onclick=()=>handle(code);
    }else if(mode==='lookup'){
      dialog.close();JaanUI.warehouseSearch(code);
    }else{
      dialog.close();
      openStockModal(p.id);
      if(mode==='adjust')document.querySelector('.stock-op[data-op=adjust]').click();
      const row=[...$('stockBatchList').children].find(r=>r.dataset.variantId===v.id);
      const input=row.querySelector('input');
      if(mode==='in')input.value='1';
      input.focus();input.select();
    }
  }
  function open(mode='sale',fn=null){
    callback=fn;last='';absent=0;
    $('scanMode').hidden=!!fn;
    $('scanMode').value=fn?'lookup':mode;
    $('scanValue').value='';
    $('scanAgain').hidden=$('scanNew').hidden=$('scanAssign').hidden=true;
    status(fn?'Считайте код для выбранного варианта.':'');
    dialog.showModal();
    start();
  }
  $('scanManual').onsubmit=e=>{e.preventDefault();handle($('scanValue').value);$('scanValue').value=''};
  $('scanMode').onchange=()=>{last='';status('');$('scanAgain').hidden=true};
  $('startVideo').onclick=()=>{if(stream){stop();help('Камера остановлена.')}else start()};
  $('scanPhoto').onclick=()=>$('scanFile').click();
  $('scanFile').onchange=async e=>{
    const f=e.target.files[0];e.target.value='';if(!f)return;
    stop();
    const id=session,url=URL.createObjectURL(f);
    try{
      const img=new Image();img.src=url;
      await Promise.all([img.decode(),decoder()]);
      if(session===id)handle(frame(img,img.naturalWidth,img.naturalHeight));
    }catch{status('Код не распознан. Обрежьте снимок до одного штрихкода или введите его вручную.')}
    finally{URL.revokeObjectURL(url)}
  };
  dialog.querySelector('.j-close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{stop();callback=null;canvas.width=1});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&dialog.open){stop();help('Камера остановлена.')}});
  window.addEventListener('pagehide',stop);
  window.JaanScan={open};
})();
