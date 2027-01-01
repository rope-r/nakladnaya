// Mobile navigation and shared actions. Storage refers to the unlocked vault.
(() => {
  'use strict';
  const $=id=>document.getElementById(id),q=s=>document.querySelector(s),esc=escapeHtml;
  const icons={
    sale:'M5 3h14v18l-3-2-4 2-4-2-3 2z M9 8h6M9 12h6',
    people:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M17 4q6 3 0 7m1 4q4 1 4 6',
    chart:'M4 20V9M10 20V4M16 20v-7M22 20H2',
    scan:'M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M7 8v8m3-8v8m3-8v8m4-8v8',
    more:'M5 11a1 1 0 1 0 .1 0M12 11a1 1 0 1 0 .1 0M19 11a1 1 0 1 0 .1 0',
    search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
    copy:'M8 8h12v13H8zM4 16H3V3h12v1'
  };
  const icon=id=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[id]}"/></svg>`;
  const modules=new Map();
  function script(src,key){
    if(window[key])return Promise.resolve();
    if(!modules.has(src))modules.set(src,new Promise((resolve,reject)=>{
      const s=document.createElement('script');
      s.src=src;s.onload=resolve;
      s.onerror=()=>{modules.delete(src);s.remove();reject(Error('Не удалось загрузить модуль. Обновите приложение с интернетом.'))};
      document.head.append(s);
    }));
    return modules.get(src);
  }
  const iOS=/iP(hone|ad|od)/.test(navigator.userAgent)||
    (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)||navigator.standalone===true;
  function canShare(payload){
    try{return !!navigator.share&&(!navigator.canShare||navigator.canShare(payload))}
    catch{return false}
  }
  function download(file){
    const link=document.createElement('a');
    link.href=URL.createObjectURL(file);link.download=file.name;
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  }
  async function share(file,feedback){
    try{
      const payload={files:[file]};
      if(!canShare(payload)){
        download(file);feedback('Файл скачан. Откройте его в «Файлах» и выберите «Поделиться».');return;
      }
      await navigator.share(payload);
    }catch(error){if(error.name!=='AbortError')feedback('Передача не удалась. Повторите попытку или сохраните файл отдельно.')}
    finally{resume()}
  }
  const nav=document.createElement('nav');
  nav.id='mobileNav';
  nav.setAttribute('aria-label','Разделы');
  const bar=document.createElement('div');
  bar.className='nav-bar';
  nav.append(bar);
  const pages=[
    ['saleTab','Продажа','sale',''],
    ['warehouseBtn','Склад','','warehouseModal'],
    ['clientsTab','Клиенты','people','customersModal'],
    ['historyBtn','История','','historyModal'],
    ['reportsTab','Аналитика','chart','reportsModal']
  ];
  function leave(){
    if(isPanelOpen('warehouseModal'))closeWarehouse();
    if(isPanelOpen('customersModal'))closeCustomers();
    if(isPanelOpen('historyModal'))closeHistory();
    if(isPanelOpen('reportsModal'))JaanReports.close();
  }
  // Existing warehouse and history buttons retain their original event handlers.
  for(const [id,title,path] of pages){
    const b=$(id)||document.createElement('button');
    b.id=id;b.className='nav-action';
    if(path)b.innerHTML=icon(path);
    b.append(title);
    bar.append(b);
  }
  nav.addEventListener('click',e=>{if(e.target.closest('button'))leave()},true);
  document.body.append(nav);
  $('saleTab').onclick=()=>$('saleScroll').scrollTo(0,0);
  $('clientsTab').onclick=openCustomers;
  $('reportsTab').onclick=()=>JaanReports.open();
  // Only the active page controls the dock. Ignore inner lists, horizontal
  // category strips, keyboard panning and iOS rubber-band overscroll.
  let scroller=null,anchor=0,hidden=false;
  const topOf=el=>Math.max(0,Math.min(el.scrollTop,el.scrollHeight-el.clientHeight));
  function showNav(){
    hidden=false;
    document.body.classList.remove('nav-away');
    if(scroller)anchor=topOf(scroller);
  }
  function activeTab(){
    const page=pages.find(([, , ,modal])=>modal&&isPanelOpen(modal))||pages[0];
    bar.style.setProperty('--tab',pages.indexOf(page));
    for(const [id] of pages)$(id).setAttribute('aria-current',id===page[0]?'page':'false');
    scroller=page[3]?$(page[3]).querySelector('.sheet'):$('saleScroll');
    showNav();
  }
  document.addEventListener('scroll',event=>{
    const source=event.target;
    if(source!==scroller||document.documentElement.hasAttribute('data-keyboard'))return;
    const y=topOf(source);
    if(y<=2){showNav();return}
    if(hidden){
      anchor=Math.max(anchor,y);
      if(anchor-y>=10)showNav();
    }else{
      anchor=Math.min(anchor,y);
      if(y-anchor>=24){
        anchor=y;hidden=true;
        document.body.classList.add('nav-away');
      }
    }
  },{capture:true,passive:true});
  nav.addEventListener('focusin',showNav);
  document.addEventListener('keydown',e=>{if(e.key==='Tab')showNav()});
  function resume(){
    parent.JaanViewport?.settle();
    showNav();
  }
  window.addEventListener('pageshow',resume);
  window.addEventListener('resize',showNav);
  window.addEventListener('focus',resume);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume()});
  new MutationObserver(showNav).observe(document.documentElement,{attributes:true,attributeFilter:['data-keyboard']});
  const observer=new MutationObserver(activeTab);
  window.addEventListener('load',()=>{
    for(const [,,,modal] of pages)if(modal)observer.observe($(modal),{attributes:true,attributeFilter:['class']});
    activeTab();
  });
  activeTab();
  const total=q('.total'),count=$('countText');
  $('grandTotal').after(count);
  const dock=document.createElement('div');
  dock.id='saleDock';
  dock.append(total);
  const buttons=document.createElement('div');
  buttons.className='dock-actions';
  buttons.append($('saveBtn'),$('printBtn'));
  total.append(buttons);
  q('.app').append(dock);
  $('saveBtn').append('Сохранить');$('printBtn').append('Печать');
  q('.top-actions').insertAdjacentHTML('beforeend',`<button class="icon-btn" id="moreBtn" aria-label="Действия и настройки">${icon('more')}</button>`);
  q('.customer-line label').textContent='Получатель';
  $('customerName').placeholder='Имя клиента';
  const tools=document.createElement('div');
  tools.className='j-inline quick-product';
  tools.innerHTML=`<button id="findProduct">${icon('search')}Найти товар на складе</button><button id="scanSale" aria-label="Сканировать товар">${icon('scan')}</button>`;
  $('editModeNote').after(tools);
  const picker=$('pickStockBtn');
  picker.innerHTML=$('findProduct').innerHTML;
  picker.className='';
  $('findProduct').replaceWith(picker);
  picker.onclick=()=>$('pickerSearch').focus();
  $('scanSale').onclick=()=>JaanScan.open();
  $('addBtn').textContent='＋ Добавить позицию';
  const more=document.createElement('dialog');
  more.className='j-dialog';more.id='moreDialog';
  more.innerHTML=`<div class="j-heading"><h2>Действия</h2><button class="j-close">Закрыть</button></div>
    <div class="j-pad">
    <div class="j-pair"><button id="discountBtn">% Скидка</button><button id="draftBtn">Черновики</button></div>
    <button class="secondary" id="allLabels">Этикетки и штрихкоды</button>
    <div id="sortSlot"></div>
    <label class="j-check"><input type="checkbox" id="photosToggle"> Фото товаров в накладной</label>
    <label>Тема<select id="themeMode"><option value="auto">Как на устройстве</option><option value="light">Светлая</option><option value="dark">Тёмная</option></select></label>
    <div class="j-pair" id="backupSlot"></div>
    <div class="j-help">JAAN · ${APP_VERSION} · пав. 609, 12 ряд</div></div>`;
  document.body.append(more);
  $('sortSlot').append(q('.sort-controls'));
  $('discountBtn').onclick=()=>{more.close();$('commentBtn').click();applyDiscount()};
  const backup=$('exportBackupBtn').parentElement;
  $('backupSlot').append(...backup.children);
  backup.remove();
  for(const id of ['sortInvoiceBtn','exportBackupBtn','importBackupBtn'])$(id).addEventListener('click',()=>more.close());
  more.querySelector('.j-close').onclick=()=>more.close();
  $('moreBtn').onclick=()=>more.showModal();
  $('allLabels').onclick=()=>{more.close();JaanLabels.open()};
  $('photosToggle').checked=localStorage.getItem('jaan-line-photos')!=='0';
  $('photosToggle').onchange=()=>{safeSet('jaan-line-photos',$('photosToggle').checked?'1':'0');render()};
  const dark=matchMedia('(prefers-color-scheme: dark)');
  $('themeMode').value=localStorage.getItem('jaan-theme')||'auto';
  const theme=()=>document.documentElement.classList.toggle('j-dark',$('themeMode').value==='dark'||$('themeMode').value==='auto'&&dark.matches);
  $('themeMode').onchange=()=>{safeSet('jaan-theme',$('themeMode').value);theme()};
  dark.addEventListener?.('change',theme);theme();
  function addLinePhoto(bar,item){
    if(!item?.productId||!$('photosToggle').checked||bar.querySelector('.line-photo'))return;
    const photo=productById(item.productId)?.photo;
    if(photo)bar.insertAdjacentHTML('afterbegin',`<div class="product-photo has-photo line-photo"><img loading="lazy" src="${safePhoto(photo)}" alt=""></div>`);
  }
  // Hydrate the thumbnails without replacing the input that may be in use.
  function refreshLinePhotos(){
    const byId=new Map(items.map(item=>[item.id,item]));
    for(const row of $('items').querySelectorAll('.row')){
      addLinePhoto(row.querySelector('.line-meta'),byId.get(row.dataset.id));
    }
  }
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  function pulse(el,enter=false){
    if(reduce.matches||!el?.animate)return;
    const start=enter?{opacity:.4,transform:'translateY(6px)'}:{opacity:.64,transform:'translateY(2px)'};
    el.animate([start,{opacity:1,transform:'none'}],{duration:enter?210:155,easing:'ease-out'});
  }
  let savedTimer;
  function saved(){
    const btn=$('saveBtn');
    clearTimeout(savedTimer);
    btn.classList.add('done');
    pulse(btn);
    savedTimer=setTimeout(()=>btn.classList.remove('done'),1200);
  }
  function lineTools(wrap,item){
    const row=wrap.querySelector('.row'),sum=row.querySelector('.sum'),bar=document.createElement('div');
    bar.className='line-meta';
    sum.replaceWith(bar);
    addLinePhoto(bar,item);
    bar.append(sum);
    for(const step of [-1,1]){
      const b=document.createElement('button');
      b.textContent=step<0?'−':'+';
      b.setAttribute('aria-label',step<0?'Уменьшить количество':'Увеличить количество');
      b.onclick=()=>{
        const input=row.querySelector('.qty'),n=parseStrictNumber(input.value||'0');
        if(n===null||n+step<0)return;
        if(step>0&&item.productId&&item.variantId){
          const p=productById(item.productId),v=variantById(p,item.variantId);
          if(!v||availableQtyForVariant(p,v)<1)return toast('Недостаточно товара на складе.');
        }
        input.value=String(Math.round((n+step)*1000)/1000).replace('.',',');
        input.dispatchEvent(new Event('input',{bubbles:true}));
        pulse(input);
      };
      bar.append(b);
    }
  }
  const stockTools=document.createElement('div');
  stockTools.className='stock-tools';
  stockTools.innerHTML=`<div class="j-inline"><button id="scanStock">${icon('scan')} Сканер</button><button id="stockLabels">Этикетки</button></div>
    <div class="j-pair"><select id="stockFilter" aria-label="Остатки"><option value="all">Все остатки</option><option value="low">Заканчиваются</option><option value="zero">Нет в наличии</option></select>
    <select id="stockView" aria-label="Вид склада"><option value="short">Список</option><option value="grid">Галерея</option><option value="full">Подробно</option></select></div>`;
  q('.warehouse-toolbar').after(stockTools);
  $('scanStock').onclick=()=>JaanScan.open('lookup');
  $('stockLabels').onclick=()=>JaanLabels.open();
  $('warehouseSearch').placeholder='Название, артикул, место или штрихкод';
  $('stockView').value=localStorage.getItem('jaan-stock-view')||'short';
  function setView(){
    const list=$('warehouseList');
    if(!$('stockView').value)$('stockView').value='short';
    list.dataset.view=$('stockView').value;
    for(const card of list.querySelectorAll('.product-card.expanded')){
      card.classList.remove('expanded');
      card.querySelector('.product-toggle').setAttribute('aria-expanded','false');
    }
  }
  setView();
  $('stockView').onchange=()=>{setView();safeSet('jaan-stock-view',$('stockView').value)};
  $('stockFilter').onchange=renderWarehouse;
  $('whZero').onclick=()=>{
    warehouseCategory='Все';warehouseSubcategory='';$('warehouseSearch').value='';
    $('stockFilter').value=$('stockFilter').value==='zero'?'all':'zero';
    renderWarehouse();
    $('warehouseList').scrollIntoView({block:'start'});
  };
  function stockFilter(p){
    return $('stockFilter').value==='zero'?productTotal(p)===0:$('stockFilter').value!=='low'||p.variants.some(v=>v.qty>0&&v.qty<=p.minStock);
  }
  function warehouseSearch(code){
    warehouseCategory='Все';warehouseSubcategory='';$('stockFilter').value='all';
    $('warehouseSearch').value=code;switchWarehouseTab('stock');openWarehouse();
  }
  $('warehouseList').addEventListener('click',e=>{
    const button=e.target.closest('.label-product');
    if(button)JaanLabels.open(button.dataset.id);
    const head=e.target.closest('.product-head');
    if(!head||e.currentTarget.dataset.view!=='short'||e.target.closest('.has-photo'))return;
    const expanded=head.closest('.product-card').classList.toggle('expanded');
    head.querySelector('.product-toggle').setAttribute('aria-expanded',String(expanded));
  });
  $('variantEditor').addEventListener('click',e=>{
    if(e.target.matches('.ve-read')){
      const field=e.target.parentNode.querySelector('.ve-code');
      JaanScan.open('assign',value=>{field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}))});
    }
  });
  // Contract prices override the customer's percentage only for the selected SKU.
  const personal=document.createElement('dialog');
  personal.className='j-dialog';
  personal.innerHTML=`<div class="j-heading"><h2>Особые цены</h2><button class="j-close">Закрыть</button></div>
    <div class="j-pad"><p class="j-help">Заменяют скидку клиента для выбранного товара. Действуют на новые позиции.</p>
    <select id="specialItem" aria-label="Товар"></select><label>Цена, BYN<input id="specialAmount" inputmode="decimal" placeholder="Например, 12,50"></label>
    <button class="primary" id="specialSave">Сохранить цену</button><div id="specialList"></div></div>`;
  document.body.append(personal);
  personal.querySelector('.j-close').onclick=()=>personal.close();
  function pricesFor(c){
    const select=$('specialItem');
    select.replaceChildren(...warehouse.map(p=>new Option(p.name+' · '+p.sku,p.id)));
    select.onchange=()=>{
      const v=c.special?.find(x=>x.productId===select.value);
      $('specialAmount').value=v?String(v.value).replace('.',','):'';
    };
    select.onchange();
    const commit=next=>{
      if(customerById(c.id)!==c){personal.close();closeCustomerStats();return alert('Клиент изменился. Откройте карточку заново.')}
      const old=c.special;
      c.special=next;
      if(!saveCustomers()){c.special=old;return alert('Не удалось записать цену.')}
      refresh();
    };
    function refresh(){
      $('specialList').innerHTML=(c.special||[]).map(x=>`<div class="j-between report-box"><span>${esc(productById(x.productId)?.name||'Удалённый товар')}</span><b>${money(x.value)}</b><button class="j-close" data-id="${esc(x.productId)}" aria-label="Сбросить цену">×</button></div>`).join('');
      select.onchange();
    }
    $('specialList').onclick=e=>{
      if(e.target.dataset.id&&confirm('Вернуться к обычной цене с учётом скидки?'))commit(c.special.filter(x=>x.productId!==e.target.dataset.id));
    };
    $('specialSave').onclick=()=>{
      const value=parseStrictNumber($('specialAmount').value);
      if(!productById(select.value)||!(value>0)||Math.abs(value*100-cents(value))>1e-6)return alert('Выберите товар и укажите положительную цену до копеек.');
      commit([...(c.special||[]).filter(x=>x.productId!==select.value),{productId:select.value,value}]);
    };
    refresh();
    personal.showModal();
  }

  function price(p,c=customerById(currentCustomerId)){
    const fixed=c?.special?.find(x=>x.productId===p.id);
    if(fixed)return fixed.value;
    return c?.rebate?cents(p.wholesalePrice*(1-c.rebate/100))/100:p.wholesalePrice;
  }
  function replaceDraft(draft){
    items=draft.items.map(i=>({...i,id:uid()}));
    elName.value=draft.customer;
    currentCustomerId=customerById(draft.customerId)?.id||'';
    currentComment=draft.comment||'';
    draftExtra={saleDate:draft.saleDate||'',discount:draft.discount||0,debtAmount:draft.debtAmount||0};
    setDraftSourceInvoice('',false,false);lastSavedFingerprint='';
    updateCommentButton();syncExtraInputs();render();
  }
  const canReplace=()=>!hasMeaningfulDraft()||draftIsAlreadySaved()||confirm('Заменить текущий несохранённый черновик?');
  function repeat(c,inv){
    const changes=[],lines=inv.items.map(i=>{
      const p=productById(i.productId),v=variantById(p,i.variantId);
      if(!i.name)return {...i,packed:false};
      if(!v){changes.push(i.name+' — проверьте вручную');return {...i,packed:false}}
      const current=price(p,c);
      if(current!==parseNum(i.price))changes.push(i.name+' — новая цена '+money(current));
      if(parseNum(i.qty)>v.qty)changes.push(i.name+' — в наличии '+v.qty);
      return {...i,price:String(current),packed:false};
    });
    if(changes.length&&!confirm(changes.join('\n')+'\nСоздать черновик?'))return;
    if(!canReplace())return;
    closeCustomerStats();closeCustomers();closeFinancePanel();
    replaceDraft({items:lines,customerId:c.id,customer:c.name});
    $('saleScroll').scrollTo(0,0);
  }
  function clientTools(c,st){
    const box=$('customerStatsContent'),fav=new Map();
    for(const inv of st.rows)for(const item of inv.items||[])fav.set(item.name,(fav.get(item.name)||0)+parseNum(item.qty));
    const top=[...fav].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,n])=>esc(name)+' · '+n).join('<br>');
    const phone=c.phone.replace(/[^\d+]/g,'');
    box.firstElementChild.insertAdjacentHTML('afterend',`<div class="client-extras"><button id="clientPrices" class="secondary">Особые цены</button>
    <div class="j-pair"><button id="newForClient" class="primary">Новая продажа</button><button id="repeatForClient" class="secondary" ${st.last?'':'disabled'}>Повторить заказ</button></div>
    ${phone?`<div class="j-pair"><a href="tel:${phone}">Позвонить</a><a href="sms:${phone}">Написать</a></div>`:''}
    ${top?`<div class="j-help">Частые покупки<br>${top}</div>`:''}</div>`);
    $('clientPrices').onclick=()=>pricesFor(c);
    $('newForClient').onclick=()=>repeat(c,{items:[{name:'',qty:'',price:''}]});
    $('repeatForClient').onclick=()=>repeat(c,st.last);
  }
  const drafts=document.createElement('dialog'),draftKey='jaan-saved-drafts-v1';
  drafts.className='j-dialog';
  drafts.innerHTML='<div class="j-heading"><h2>Черновики</h2><button class="j-close">Закрыть</button></div><div class="j-pad"><p class="j-help">Копии на этом устройстве. Открываются как новые продажи без списания со склада.</p><button class="primary" id="holdDraft">Отложить текущую продажу</button><div id="heldList"></div></div>';
  document.body.append(drafts);
  drafts.querySelector('.j-close').onclick=()=>drafts.close();
  function drawDrafts(){
    const list=JSON.parse(localStorage.getItem(draftKey)||'[]');
    $('heldList').innerHTML=list.map((d,i)=>`<div class="j-inline"><button data-open="${i}">${esc(d.customer||'Без имени')} · ${d.items.length} поз.</button><button data-remove="${i}" aria-label="Удалить черновик">×</button></div>`).join('');
    $('heldList').onclick=e=>{
      const {open,remove}=e.target.dataset;
      if(open!=null&&canReplace()){replaceDraft(list[open]);drafts.close()}
      if(remove!=null&&confirm('Удалить эту копию черновика?')){list.splice(Number(remove),1);safeSet(draftKey,JSON.stringify(list));drawDrafts()}
    };
    $('holdDraft').disabled=!hasMeaningfulDraft()||!!draftSourceInvoiceId;
    $('holdDraft').onclick=()=>{
      list.unshift({customer:elName.value,customerId:currentCustomerId,items,comment:currentComment,...draftExtra});
      if(!safeSet(draftKey,JSON.stringify(list)))return alert('Не удалось сохранить черновик.');
      drafts.close();clearInvoiceNow();
    };
  }
  $('draftBtn').onclick=()=>{more.close();drawDrafts();drafts.showModal()};
  window.JaanUI={pulse,saved,script,iOS,canShare,download,share,price,lineTools,refreshLinePhotos,stockFilter,warehouseSearch,clientTools};
})();
