// Cost basis belongs to the sale. Never substitute today's cost for an old invoice.
(() => {
  'use strict';
  const $=id=>document.getElementById(id),esc=escapeHtml;
  const panel=document.createElement('div');
  panel.className='modal';panel.id='reportsModal';panel.setAttribute('aria-hidden','true');
  panel.innerHTML=`<div class="sheet">
    <div class="sheet-head"><div class="sheet-title">Аналитика</div><button class="close">Закрыть</button></div>
    <div class="j-tabs" id="reportPeriod"><button data-period="day">Сегодня</button><button data-period="week">7 дней</button><button data-period="month">Месяц</button><button data-period="all">Всё</button></div>
    <div id="reportBody"></div>
    <div class="j-pair"><button class="secondary" id="reportPDF">Отчёт PDF</button><button class="primary" id="addExpense">＋ Расход</button></div>
    <div id="expenseList"></div><div id="reportStock"></div></div>`;
  document.body.append(panel);
  const expense=document.createElement('dialog');
  expense.className='j-dialog';
  expense.innerHTML=`<div class="j-heading"><h2>Записать расход</h2><button class="j-close">Отмена</button></div>
    <form class="j-pad"><label>Назначение<input required id="expenseName" maxlength="120" placeholder="Например, аренда"></label>
    <div class="j-pair"><label>Сумма, BYN<input required id="expenseValue" inputmode="decimal" placeholder="0,00"></label><label>Дата<input type="date" required id="expenseDate"></label></div>
    <button class="primary">Сохранить</button></form>`;
  document.body.append(expense);
  $('stockNote').parentElement.insertAdjacentHTML('beforebegin',`<details id="receiptCosts"><summary>Себестоимость партии</summary>
    <div class="receipt-fields"><label>Цена за штуку<input inputmode="decimal" id="receiptPrice"></label>
    <label>Валюта<select id="receiptCurrency"><option>RUB</option><option>BYN</option><option>USD</option></select></label>
    <label>BYN за 1 ед.<input id="receiptRate" inputmode="decimal"></label>
    <label>Доставка, BYN<input id="receiptFreight" inputmode="decimal" placeholder="0"></label></div>
    <p class="j-help">Укажите цену и курс этой поставки. Стоимость доставки распределится по всем принятым единицам. Без данных сохранится прежняя себестоимость.</p></details>`);
  let period='month';
  $('receiptCurrency').onchange=()=>{
    const c=$('receiptCurrency').value;
    $('receiptRate').disabled=c==='BYN';
    $('receiptRate').value=c==='BYN'?'1':c==='RUB'?(purchaseRate()||''):'';
  };
  function resetReceipt(p){
    $('receiptCosts').open=false;
    $('receiptPrice').value='';$('receiptPrice').placeholder=p.purchasePrice||'0';
    $('receiptCurrency').value=p.purchaseCurrency;
    $('receiptCurrency').onchange();$('receiptFreight').value='';
  }
  function cost(p,exchange=purchaseRate()){
    return savedCost(p)||purchaseCost(p,exchange);
  }
  function receive(p,ops){
    if(!$('receiptPrice').value.trim()&&!$('receiptFreight').value.trim())return true;
    const purchase=parseStrictNumber($('receiptPrice').value),exchange=parseStrictNumber($('receiptRate').value),freight=parseStrictNumber($('receiptFreight').value||'0');
    if(!(purchase>0)||!(exchange>0)||freight===null||freight<0){alert('Проверьте цену, курс и доставку в себестоимости партии.');return false}
    const current=productTotal(p),prev=cost(p),added=ops.reduce((a,x)=>a+x.n,0);
    if(current&&!prev&&!confirm('У прежнего остатка нет себестоимости в BYN. Оценить его по цене новой партии без доставки?'))return false;
    const next=((prev?.unitCostBYN||purchase*exchange)*current+purchase*exchange*added+freight)/(current+added);
    if(!Number.isFinite(next)||!Number.isSafeInteger(cents(next))){alert('Слишком большая сумма.');return false}
    p.unitCostBYN=next;
    delete p.costRateRUB;
    if(current&&(prev?.costEstimated||prev?.costRateRUB||!prev))p.costEstimated=true;
    else delete p.costEstimated;
    p.lastReceipt={date:localDay(new Date()),purchase,currency:$('receiptCurrency').value,exchange,freight,added};
    return true;
  }
  function snapshot(inv,source){
    const previous=new Map();
    if(source)for(const [i,line] of source.items.entries()){
      if(line.productId)previous.set(line.productId,source.costs?.[i]??null);
    }
    const rate=purchaseRate();
    return inv.items.map(line=>{
      if(previous.has(line.productId))return previous.get(line.productId);
      const p=productById(line.productId);
      if(!p)return null;
      const basis=cost(p,rate);
      if(!basis)return null;
      const {unitCostBYN:unit,costRateRUB:exchange,costEstimated}=basis;
      return {unit,category:p.category,...(exchange?{exchange}:{}),...(costEstimated||exchange?{estimated:true}:{})};
    });
  }
  function summary(){
    const now=new Date(),today=localDay(now),from=new Date(now);
    if(period==='week')from.setDate(from.getDate()-6);
    if(period==='month')from.setDate(1);
    const start=period==='all'?'':localDay(from);
    // Compare equal calendar windows, including across DST and month boundaries.
    const days=period==='month'?now.getDate():period==='week'?7:1;
    const back=n=>localDay(new Date(now.getFullYear(),now.getMonth(),now.getDate()-n));
    const prior=back(days*2-1),daily=new Map();
    const plotDays=period==='all'?30:days<2?7:days;
    for(let i=plotDays-1;i>=0;i--)daily.set(back(i),0);
    let previous=0;
    const includes=day=>day&&day>=start&&day<=today;
    let sales=0,count=0,base=0,unknown=0,estimated=0,units=0;
    const groups=new Map(),clients=new Map(),products=new Map();
    function add(map,key,amount){map.set(key,(map.get(key)||0)+amount)}
    for(const inv of history){
      const date=invDate(inv);
      if(!date)continue;
      const day=localDay(date);
      if(day>today)continue;
      const amount=cents(invoiceAmount(inv));
      if(daily.has(day))add(daily,day,amount);
      if(day<start){
        if(day>=prior)previous+=amount;
        continue;
      }
      const gross=totalOf(inv.items);
      sales+=amount;count++;
      add(clients,inv.customer||'Без имени',amount);
      // Round the cumulative share. Rounding each row independently can
      // allocate more than the entire payment before the last item.
      let allocated=0,runningGross=0;
      if(!inv.items.length&&amount)unknown++;
      inv.items.forEach((line,i)=>{
        const qty=parseNum(line.qty),entry=inv.costs?.[i],unit=entry?.unit;
        units+=qty;
        runningGross+=qty*parseNum(line.price);
        const cumulative=i===inv.items.length-1?amount:(gross?Math.round(amount*(runningGross/gross)):0);
        const revenue=cumulative-allocated;
        allocated=cumulative;
        add(groups,entry?.category||'Без категории',revenue);
        if(!Number.isFinite(unit)||unit<=0){unknown++;return}
        if(entry.estimated)estimated++;
        const value=cents(unit*qty);
        base+=value;
        add(products,line.name,revenue-value);
      });
    }
    const expenses=readExpenses().filter(x=>includes(x.date)),spent=expenses.reduce((sum,x)=>sum+x.amount,0);
    const outstanding=debtorRows().reduce((n,r)=>n+cents(r.balance),0);
    const fmt=n=>money(n/100);
    const known=n=>unknown?'—':(estimated?'≈ ':'')+fmt(n);
    const metrics=[
      ['Себестоимость',known(base)],['Валовая прибыль',known(sales-base)],
      ['Расходы',fmt(spent)],['После расходов',known(sales-base-spent)],
      ['Маржа',!unknown&&sales>0?(estimated?'≈ ':'')+formatHintNumber(100*(sales-base)/sales,1)+' %':'—'],
      ['Средний чек',fmt(count?sales/count:0)],['Долги на сегодня',fmt(outstanding)],['Продано, шт.',units.toLocaleString('ru-RU')]
    ];
    const note=unknown?`Без себестоимости: ${unknown} строк. Прибыль и маржа за период не рассчитаны.`:
      estimated?'Прибыль оценочная. Для части закупок использован сохранённый курс на дату расчёта.':'Выручка учитывает скидки и продажи в долг. Оплата долгов не считается повторной продажей.';
    return {start,today,daily,days,previous,metrics,expenses,sales,count,note,groups,clients,products};
  }
  function rank(title,map){
    const rows=[...map].sort((a,b)=>b[1]-a[1]).slice(0,5);
    if(!rows.length)return '';
    return `<div class="report-box"><h3>${title}</h3>${rows.map(([name,n])=>`<div class="j-between"><span>${esc(name)}</span><b>${money(n/100)}</b></div>${n>0?`<meter min="0" max="${rows[0][1]}" value="${n}"></meter>`:''}`).join('')}</div>`;
  }
  function valuation(){
    const exchange=purchaseRate();
    let frozen=0,missing=0,zero=0,noRate=0,estimated=0;
    for(const p of warehouse){
      const qty=productTotal(p);
      if(!qty){zero++;continue}
      const basis=cost(p,exchange);
      if(!basis){
        missing++;
        if(!exchange&&p.purchaseCurrency==='RUB'&&p.purchasePrice>0)noRate++;
        continue;
      }
      frozen+=cents(basis.unitCostBYN*qty);
      if(basis.costRateRUB||basis.costEstimated)estimated++;
    }
    const notes=[];
    if(estimated)notes.push('С расчётной себестоимостью · '+estimated);
    if(noRate)notes.push('Нет курса RUB → BYN · '+noRate);
    if(missing>noRate)notes.push('Без себестоимости · '+(missing-noRate)+' из '+(warehouse.length-zero));
    const amount=missing&&missing===warehouse.length-zero?'—':(estimated?'≈ ':'')+money(frozen/100);
    return {amount,note:notes.join(' • '),zero,noRate};
  }
  const rateDialog=document.createElement('dialog');
  rateDialog.className='j-dialog';
  rateDialog.setAttribute('aria-labelledby','stockRateTitle');
  rateDialog.innerHTML=`<div class="j-heading"><h2 id="stockRateTitle">Курс RUB → BYN</h2><button class="j-close">Отмена</button></div>
    <form class="j-pad"><label>BYN за 1 RUB<input required id="stockRate" inputmode="decimal" autocomplete="off"></label>
    <p class="j-help" id="stockRateHelp" role="status"></p><button class="primary">Применить</button></form>`;
  document.body.append(rateDialog);
  rateDialog.querySelector('.j-close').onclick=()=>rateDialog.close();
  $('whSetRate').onclick=()=>{
    $('stockRate').value='';
    $('stockRateHelp').textContent='Курс сохранится для новых закупок и заполнит только недостающую себестоимость.';
    rateDialog.showModal();
  };
  rateDialog.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    const rate=purchaseRate({rate:$('stockRate').value});
    if(!rate){$('stockRateHelp').textContent='Введите положительный курс за один рубль.';return}
    const previous=localStorage.getItem(PRICE_HINT_KEY);
    const next=warehouse.map(p=>({...p}));
    if(!fillMissingCosts(next,rate)){$('stockRateHelp').textContent='Проверьте курс и закупочные цены.';return}
    const hints={...storedPriceHints(),rate:String(rate).replace('.',',')};
    if(!safeSet(PRICE_HINT_KEY,JSON.stringify(hints))){$('stockRateHelp').textContent='Не удалось сохранить курс.';return}
    const before=warehouse;
    warehouse=next;
    if(!saveWarehouse()){
      warehouse=before;
      if(previous===null)localStorage.removeItem(PRICE_HINT_KEY);else safeSet(PRICE_HINT_KEY,previous);
      $('stockRateHelp').textContent='Не удалось сохранить склад.';return;
    }
    rateDialog.close();
    stockSummary();
  };
  const stockForms=new Intl.PluralRules('ru');
  function stockSummary(){
    const {amount,note,zero,noRate}=valuation();
    const pluralForm=(n,one,few,many)=>({one,few,many})[stockForms.select(n)]||many;
    $('whZeroCount').textContent=zero;
    $('whZeroCount').nextElementSibling.textContent=pluralForm(zero,'товар','товара','товаров');
    $('whLowCount').nextElementSibling.textContent=pluralForm(Number($('whLowCount').textContent),'вариант','варианта','вариантов');
    $('whZero').setAttribute('aria-pressed',$('stockFilter').value==='zero');
    $('whValue').textContent=amount;
    $('whMissing').textContent=note;
    $('whSetRate').hidden=!noRate;
  }
  function inventory(){
    const {amount,note}=valuation();
    const sold=new Map(),last=new Map();
    const since=new Date();since.setDate(since.getDate()-29);
    const start=localDay(since),today=localDay(new Date());
    for(const inv of history){
      const day=invDate(inv);
      if(!day||localDay(day)>today)continue;
      for(const line of inv.items||[]){
        if(!line.productId)continue;
        if(!last.has(line.productId)||day>last.get(line.productId))last.set(line.productId,day);
        if(localDay(day)>=start)sold.set(line.productId,(sold.get(line.productId)||0)+parseNum(line.qty));
      }
    }
    const slow=[],supply=[];
    for(const p of warehouse){
      const qty=productTotal(p);
      if(!qty)continue;
      const date=last.get(p.id)||new Date(p.createdAt);
      // Count calendar days, regardless of the time of sale and DST.
      const age=Math.round((Date.parse(today)-Date.parse(localDay(date)))/86400000);
      if(age>=30)slow.push({p,n:age});
      if(sold.get(p.id))supply.push({p,n:Math.floor(qty*30/sold.get(p.id))});
    }
    const rows=arr=>arr.slice(0,8).map(({p,n})=>`<div class="j-between"><span>${esc(p.name)} · ${esc(p.sku)}</span><b>${n} дн.</b></div>`).join('')||'<p class="j-help">Нет данных</p>';
    $('reportStock').innerHTML=`<div class="report-box"><h3>Остатки по себестоимости</h3><b>${amount}${amount==='—'?'':' BYN'}</b><p class="j-help">${note||'На сегодня'}</p></div>
      <div class="report-box"><h3>На сколько хватит товара</h3><p class="j-help">По продажам за 30 дней</p>${rows(supply.sort((a,b)=>a.n-b.n))}</div>
      <div class="report-box"><h3>Без продаж от 30 дней</h3>${rows(slow.sort((a,b)=>b.n-a.n))}</div>`;
  }
  function revenueCard(s){
    const values=[...s.daily.values()],max=Math.max(...values);
    const points=values.map((v,i)=>[4+112*i/(values.length-1),44-39*v/(max||1)]);
    const [x,y]=points.at(-1);
    const short=day=>day.slice(8)+'.'+day.slice(5,7);
    const chart=max>0?`<div class="trend"><svg viewBox="0 0 120 50" role="img" aria-label="Выручка по дням в BYN. ${values.map(v=>money(v/100)).join(' · ')}">
      <path d="M4 44H116" stroke="#ffffff40" stroke-dasharray="2 3"/>
      <polyline points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4"/>
      <circle cx="${x}" cy="${y}" r="3.5" fill="currentColor"/></svg><small>${short(s.daily.keys().next().value)} – ${short(s.today)}</small></div>`:'';
    const delta=s.sales-s.previous;
    const compare=s.days===1?'за вчера · '+money(s.previous/100)+' BYN':`к предыдущим ${s.days} дн.`;
    const change=!s.start?'':`<small class="delta">${delta>0?'+':''}${money(delta/100)} BYN · ${compare}</small>`;
    return `<div class="report-hero tile-main"><div><span>Выручка · BYN</span><strong>${money(s.sales/100)}</strong>${s.count} ${pluralInvoice(s.count)}</div>${chart}${change}</div>`;
  }
  function renderReport(){
    const s=summary();
    for(const b of $('reportPeriod').children)b.classList.toggle('active',b.dataset.period===period);
    $('reportBody').innerHTML=`${revenueCard(s)}
      <div class="report-grid">${s.metrics.map(([label,value])=>`<div><span class="j-help">${label}</span><b>${value}</b></div>`).join('')}</div>
      <p class="j-help" style="margin-top:10px">${s.note}</p>
      ${rank('Выручка по категориям',s.groups)}${rank('Клиенты по выручке',s.clients)}${rank('Прибыль товаров с известной стоимостью',s.products)}`;
    $('expenseList').innerHTML=s.expenses.map(x=>`<div class="j-between report-box"><span>${esc(x.date)} · ${esc(x.name)}</span><b>${money(x.amount/100)}</b><button class="j-link" data-expense="${esc(x.id)}" aria-label="Удалить расход">×</button></div>`).join('');
    inventory();
  }
  // A download in a Home Screen app launches a separate iOS document window.
  // Keep the summary and the scroll position here. Share the prepared file
  // on a fresh user gesture, including after a slow first font load.
  function showReport(file,periodText,rows,note){
    const preview=document.createElement('dialog');
    preview.className='j-dialog';
    preview.id='reportPreview';
    preview.setAttribute('aria-labelledby','reportPreviewTitle');
    const share=JaanUI.canShare({files:[file]});
    preview.innerHTML=`<div class="j-heading"><h2 id="reportPreviewTitle">Отчёт PDF</h2><button class="j-close">Закрыть</button></div>
      <div class="j-pad">
        <b>${esc(periodText)}</b>
        <div class="report-box">${rows.map(([name,value])=>`<div class="j-between"><span>${esc(name)}</span><b>${esc(String(value))}</b></div>`).join('')}</div>
        <p class="j-help">${esc(note)}</p>
        <button class="primary" id="reportSend">${share?'Поделиться PDF':'Скачать PDF'}</button>
        <p class="j-help" role="status">${share?'Чтобы оставить копию на устройстве, выберите «Сохранить в Файлы».':''}</p>
      </div>`;
    preview.querySelector('.j-close').onclick=()=>preview.close();
    preview.onclose=()=>preview.remove();
    const send=preview.querySelector('#reportSend');
    send.onclick=async()=>{
      if(!share){JaanUI.download(file);return}
      send.disabled=true;
      try{await JaanUI.share(file,text=>preview.querySelector('[role=status]').textContent=text)}
      finally{send.disabled=false}
    };
    document.body.append(preview);
    preview.showModal();
  }
  async function pdfReport(){
    const s=summary();
    $('reportPDF').disabled=true;
    try{
      const {lib,fontkit,regular}=await JaanCataloguePdf.prepare(),pdf=await lib.PDFDocument.create();
      pdf.registerFontkit(fontkit);
      const font=await pdf.embedFont(regular,{subset:true}),page=pdf.addPage([595.28,841.89]);
      const text=(line,y,size=13,x=42)=>page.drawText(line,{font,size,x,y,maxWidth:510,lineHeight:19});
      text('JAAN   /   Отчёт о продажах',770,23);
      const periodText=(s.start||'Все даты')+' — '+s.today+'   ·   BYN';
      const rows=[['Выручка',money(s.sales/100)],['Накладных',String(s.count)],...s.metrics];
      text(periodText,730);
      rows.forEach(([name,value],i)=>{text(name,675-i*38);text(String(value),675-i*38,13,340)});
      text(s.note,240,12);
      const file=new File([await pdf.save()],'JAAN-report-'+s.today+'.pdf',{type:'application/pdf'});
      if(!panel.classList.contains('show'))return;
      if(JaanUI.iOS)showReport(file,periodText,rows,s.note);
      else JaanUI.download(file);
    }catch(e){alert('Не удалось создать отчёт. '+e.message)}
    finally{$('reportPDF').disabled=false}
  }
  function open(){
    renderReport();panel.classList.add('show');panel.setAttribute('aria-hidden','false');panel.firstElementChild.scrollTop=0;
  }
  function close(){panel.classList.remove('show');panel.setAttribute('aria-hidden','true')}
  panel.querySelector('.close').onclick=close;
  panel.onclick=e=>{if(e.target===panel)close()};
  $('reportPeriod').onclick=e=>{if(e.target.dataset.period){period=e.target.dataset.period;renderReport()}};
  $('reportPDF').onclick=pdfReport;
  $('addExpense').onclick=()=>{
    expense.querySelector('form').reset();
    $('expenseDate').value=$('expenseDate').max=localDay(new Date());expense.showModal();
  };
  expense.querySelector('.j-close').onclick=()=>expense.close();
  function write(rows){
    try{replaceExpenses(rows);queueCloudSync();renderReport();return true}
    catch(e){alert('Проверьте сохранение расхода. '+e.message);return false}
  }
  expense.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    const name=$('expenseName').value.trim(),date=$('expenseDate').value,value=parseStrictNumber($('expenseValue').value);
    if(!name||!(value>0)||!Number.isSafeInteger(cents(value))||Math.abs(cents(value)-value*100)>1e-6||!validSaleDay(date)||date>localDay(new Date()))return alert('Проверьте название, дату и сумму до копеек.');
    if(write([{id:uid(),date,name,amount:cents(value)},...readExpenses()]))expense.close();
  };
  $('expenseList').onclick=e=>{
    const id=e.target.dataset.expense;
    if(id&&confirm('Удалить расход из отчётов?'))write(readExpenses().filter(x=>x.id!==id));
  };
  window.JaanReports={valuation,stockSummary,open,close,renderReport,summary,snapshot,resetReceipt,receive};
})();
