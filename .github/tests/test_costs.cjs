// Optional browser regression test. Run with Node and Playwright installed outside the PWA.
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {test}=require('node:test');
const {chromium,webkit}=require('playwright');

test('Restore purchase costs without repricing stock or historical invoices', async t=>{
  const engine=process.env.JAAN_WEBKIT?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===chromium?process.env.JAAN_CHROMIUM:webkit.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  // Isolated origin and vault. Intercept every request, including cloud sync.
  const root=path.resolve(__dirname,'../..');
  const origin='http://localhost:8761';
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    const file=path.join(root,url.pathname==='/'?'index.html':url.pathname);
    if(url.origin!==origin||!file.startsWith(root+path.sep))return route.abort();
    return route.fulfill({path:file});
  });
  const code='729581';
  async function unlock(first){
    if(first){
      await page.goto(origin);
      await page.fill('#newCode',code);
      await page.fill('#repeatCode',code);
      await page.click('#dialogSubmit');
      await page.check('#recoveryAcknowledged');
      await page.click('#dialogSubmit');
    }else{
      await page.reload();
      for(const key of code+'=')await page.click(`[data-key="${key}"]`);
    }
    await page.waitForFunction(()=>document.querySelector('iframe')?.contentWindow?.jaanStartupReady);
    const frame=page.frames().find(f=>f.url().endsWith('/app.html'));
    await frame.evaluate(()=>jaanStartupReady);
    return frame;
  }
  let frame=await unlock(true);
  await frame.evaluate(async()=>{
    localStorage.setItem(PRICE_HINT_KEY_LEGACY,JSON.stringify({rate:'0,035',usdRate:'80'}));
    warehouse=Array.from({length:340},(_,i)=>normalizeProduct({
      id:'p'+i,sku:'S'+i,name:'Ремень '+i,purchaseCurrency:'RUB',purchasePrice:500,retailPrice:120,
      variants:[{id:'var'+i,color:'Синий',qty:10,barcode:'88888'+i}]
    }));
    warehouse[0].unitCostBYN=13.25;
    warehouse[0].lastReceipt={freight:20,added:10};
    warehouse[1].purchasePrice=15;
    warehouse[1].purchaseCurrency='BYN';
    warehouse[2].purchasePrice=0;
    warehouse[3].variants[0].qty=0;
    saveWarehouse();
    await parent.JaanVault.flush();
  });
  frame=await unlock(false);
  const read=()=>frame.evaluate(()=>JSON.parse(localStorage.getItem(WAREHOUSE_KEY)));
  const stock=await read();
  assert.equal(stock.length,340);
  assert.equal(stock.filter(p=>p.unitCostBYN).length,339);
  assert.equal(stock[0].lastReceipt.freight,20);
  assert.deepEqual(stock.slice(0,5).map(p=>p.unitCostBYN),[13.25,15,undefined,17.5,17.5]);
  assert.equal(stock[4].costRateRUB,0.035);
  assert.equal(stock[4].variants[0].barcode,'888884');
  assert.deepEqual(await frame.evaluate(()=>{
    const inv={items:[{productId:'p4'}]};
    const snap=JaanReports.snapshot(inv)[0];
    return [snap.unit,snap.estimated,JaanReports.snapshot(inv,{...inv,costs:[null]})[0],
      JaanReports.snapshot(inv,{...inv,costs:[{unit:11}]})[0].unit,fillMissingCosts(warehouse,.07)];
  }),[17.5,true,null,11,0]);
  await frame.evaluate(async()=>{
    localStorage.setItem(PRICE_HINT_KEY,JSON.stringify({rate:'0,07'}));
    await parent.JaanVault.flush();
  });
  frame=await unlock(false);
  assert.deepEqual(await read(),stock);

  // Neither last device's rate nor a form placeholder can value another cloud snapshot.
  const remote={warehouse:[stock[4],stock[5],stock[2],stock[0]],customers:[],history:[],movements:[]};
  for(const p of remote.warehouse.slice(0,2)){delete p.unitCostBYN;delete p.costRateRUB}
  await frame.evaluate(state=>cloudApplyState(state,1),remote);
  assert.equal((await read())[0].unitCostBYN,undefined);
  await frame.click('#warehouseBtn');
  await frame.evaluate(()=>openProductModal('p4'));
  assert.equal(await frame.inputValue('#productExchangeRate'),'');
  assert.match(await frame.textContent('#priceHintNote'),/для примера/);
  await frame.click('#saveProduct');
  await frame.locator('#productModal').waitFor({state:'hidden'});
  assert.equal((await read())[0].unitCostBYN,undefined);
  await frame.evaluate(()=>openProductModal('p4'));
  await frame.fill('#productExchangeRate','0,09');
  await frame.evaluate(()=>closeProductModal(true));
  assert.equal(await frame.evaluate(()=>purchaseRate()),null);
  await frame.click('#whSetRate');
  const apply='dialog[open] form .primary';
  for(const invalid of ['0','-1','1,2,3']){
    await frame.fill('#stockRate',invalid);
    await frame.click(apply);
    assert.equal(await frame.isVisible('#stockRate'),true);
  }
  await frame.fill('#stockRate','0,04');
  await frame.click(apply);
  assert.equal(await frame.isVisible('#whSetRate'),false);
  assert.deepEqual((await read()).map(p=>p.unitCostBYN),[20,20,undefined,13.25]);
  const amount=await frame.textContent('#whValue');
  assert.match(amount,/≈ 532,50/);
  assert.match(await frame.textContent('#whMissing'),/1 из 4/);
  await frame.click('[data-wtab=analytics]');
  assert.equal(await frame.textContent('#warehouseAnalyticsPane .tile-main strong'),amount);
  await frame.click('#closeWarehouse');
  await frame.click('#reportsTab');
  assert.equal(await frame.textContent('#reportStock b'),amount+' BYN');
  await frame.click('#saleTab');

  await frame.evaluate(state=>cloudApplyState({...state,priceHints:{rate:'0,05'}},2),remote);
  assert.equal((await read())[0].unitCostBYN,25);
  assert.deepEqual(await frame.evaluate(()=>{
    const E=JaanWarehouseExcel;
    const base=E.snapshot(warehouse,'2026-01-01','fixture');
    const model={...base,variantRows:[],productRows:[{row:2,id:'p4',values:{purchasePrice:100}}]};
    const plan=E.plan(model,warehouse);
    if(plan.errors.length)return plan.errors;
    const result=E.materialize(plan,uid,new Date().toISOString());
    const p=result.warehouse.find(x=>x.id==='p4');
    const before=p.unitCostBYN??null;
    fillMissingCosts(result.warehouse);
    return [before,p.unitCostBYN,p.costRateRUB,result.movements.length];
  }),[null,5,.05,0]);
  assert.deepEqual(errors,[]);
});
