'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const openTestApp=require('./browser.cjs');

test('Sales, stock, summary and mobile layouts',async t=>{
  const {page,errors,unlock}=await openTestApp(t);
  const frame=await unlock(true);
  const by=selector=>frame.locator(selector);
  const tap=selector=>by(selector).click();
  const messages=[];
  page.on('dialog',async d=>{messages.push(d.message());await d.dismiss()});
  await frame.evaluate(()=>{
    const canvas=document.createElement('canvas');
    warehouse=[normalizeProduct({id:'px',name:'Ремень из кожи',sku:'P1',category:'А',
      variants:[{id:'one',color:'Чёрный',qty:5,barcode:'123457'}],
      wholesalePrice:12,retailPrice:23,photo:canvas.toDataURL(),zone:'Зал'})];
    items=[{id:'i',name:'Ремень из кожи',qty:'4',price:'12',productId:'px',variantId:'one',packed:true}];
    render();
  });
  await t.test('Deduct draft lines once and reject another unit at the limit',async()=>{
    await frame.evaluate(()=>openPickerQty('px'));
    const quantity=by('.picker-variant-qty');
    assert.equal(await quantity.getAttribute('max'),'1');
    await quantity.fill('2');
    await tap('#confirmPickerQty');
    assert.match(messages.pop(),/недостаточно/);
    await tap('#cancelPickerQty');
    const plus='.line-meta button:last-child';
    await tap(plus);
    assert.deepEqual(await frame.evaluate(()=>[items[0].qty,items[0].packed]),['5',false]);
    await tap(plus);
    assert.equal(await by('.row .qty').inputValue(),'5');
    await tap('.line-meta button:first-of-type');
    assert.equal(await by('.row .qty').inputValue(),'4');
    await frame.evaluate(()=>openPickerQty('px'));
    await quantity.fill('1');
    await tap('#confirmPickerQty');
    assert.deepEqual(await frame.evaluate(()=>{
      const p=warehouse[0];
      const available=()=>productAvailableForPicker(p);
      const full=available();
      // One original sale of 5 was posted. The draft still contains 4 + 1.
      p.variants[0].qty=0;
      history=[{id:'old',stockPosted:true,stockLines:[{productId:'px',variantId:'one',qty:5}]}];
      draftSourceInvoiceId='old';
      const edit=available();
      items[0].qty='2';
      const reduced=available();
      p.variants[0].qty=5;
      draftSourceInvoiceId='';
      history=[];
      return [full,edit,reduced,available(),validateInvoiceStock(currentSnapshot()).ok];
    }),[0,0,2,2,true]);
  });
  await t.test('Cent rounding, large quantities and allocation after discount',async()=>{
    const result=await frame.evaluate(()=>{
      const comparison=[money(1.005),cents(1.005),cents(-1.005),cents(1e-8),parseStrictInt('9007199254740993')];
      const allocation=[];
      for(let paid=0;paid<=400;paid++){
        history=[{id:'invoice',saleDate:localDay(new Date()),total:paid/100,
          items:[1,2,3,4].map(n=>({name:'item'+n,price:'1',qty:'1'})),
          costs:[1,2,3,4].map(n=>({category:String(n),unit:.1}))}];
        const values=[...JaanReports.summary().groups.values()];
        if(values.some(n=>n<0)||values.reduce((a,b)=>a+b,0)!==paid)allocation.push(paid);
      }
      history=[];
      return {comparison,allocation};
    });
    assert.deepEqual(result,{comparison:['1,01',101,-101,0,null],allocation:[]});
  });
  await t.test('One accessible disclosure in list view, with independent photo action',async()=>{
    await tap('#warehouseBtn');
    const toggle=frame.getByRole('button',{name:'Ремень из кожи',exact:true});
    const details=by('#warehouseList .variants');
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    assert.ok(await toggle.evaluate(b=>b.getAttribute('aria-controls').split(' ').every(id=>document.getElementById(id))));
    await toggle.focus();
    for(const key of ['Enter','Space']){
      await page.keyboard.press(key);
      assert.equal(await details.isVisible(),key==='Enter');
      assert.equal(await toggle.getAttribute('aria-expanded'),String(key==='Enter'));
      assert.ok(await toggle.evaluate(b=>document.activeElement===b));
    }
    await tap('#warehouseList .product-photo');
    assert.ok(await by('#photoViewer').isVisible());
    await tap('#photoViewerClose');
    assert.equal(await details.isVisible(),false);
    await tap('#warehouseList .product-sku');
    assert.ok(await details.isVisible());
    for(const mode of ['grid','full']){
      await by('#stockView').selectOption(mode);
      assert.equal(await toggle.count(),0);
      await tap('#warehouseList .product-name');
      assert.equal(await by('#warehouseList .product-card.expanded').count(),0);
      assert.equal(await details.isVisible(),mode==='full');
      assert.equal(await by('.gallery-price').isVisible(),mode==='grid');
    }
    await by('#stockView').selectOption('short');
    await by('#warehouseSearch').fill('P1');
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await by('#warehouseSearch').fill('');
  });
  await t.test('No overflow, usable buttons and readable text in both themes',async()=>{
    await frame.evaluate(()=>{
      Object.assign(warehouse[0],{sku:'X'.repeat(48),name:'Кошелёк на молнии с длинным ремешком',wholesalePrice:12345.67,retailPrice:19999.99,wholesaleUsd:1234.56});
      renderWarehouse();
    });
    const check=async selectors=>{
      const violations=await frame.evaluate(selectors=>{
        const failures=[];
        for(const el of document.querySelectorAll(selectors)){
          const {width,height}=el.getBoundingClientRect();
          if(!width)continue;
          if(el.scrollWidth>el.clientWidth+1||(el.tagName==='BUTTON'&&(height<44||width<44)))failures.push([el.className,width,height,el.scrollWidth,el.clientWidth]);
        }
        return failures;
      },selectors);
      assert.deepEqual(violations,[]);
    };
    for(const width of [320,390,768]){
      await page.setViewportSize({width,height:844});
      await frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      for(const mode of ['short','grid','full']){
        await by('#stockView').selectOption(mode);
        if(mode==='short')await tap('.product-toggle');
        await check('.warehouse-tab,#warehouseList,.product-card,.product-prices,.product-actions button,.product-toggle');
      }
    }
    await page.setViewportSize({width:320,height:844});
    await by('#stockView').selectOption('short');
    assert.equal(await by('.product-prices b').first().evaluate(el=>getComputedStyle(el).fontSize),'14px');
    await frame.evaluate(()=>openProductModal('px'));
    await check('.ve-read,.ve-delete,.variant-edit-row,.price-hint-panel');
    for(const dark of [true,false]){
      const colors=await frame.evaluate(dark=>{
        document.documentElement.classList.toggle('j-dark',dark);
        const css=s=>getComputedStyle(document.querySelector(s));
        return [css('.price-hint-panel').backgroundColor,css('.cloud-status-box').backgroundColor,
          css('#priceHintNote').color,css('#cloudStatusDetail').color,css('#productExchangeRate').fontSize];
      },dark);
      const bg=dark?'rgb(28, 41, 60)':'rgb(255, 255, 255)';
      const text=dark?'rgb(179, 194, 213)':'rgb(98, 113, 133)';
      assert.deepEqual(colors,[bg,bg,text,text,'16px']);
    }
    await frame.evaluate(()=>{closeProductModal(true);closeWarehouse()});
    await check('.line-meta button,.line-meta .sum');
  });
  assert.deepEqual(messages,[]);
  assert.deepEqual(errors,[]);
});
