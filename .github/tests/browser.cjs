// Render the real app and its login flow without connecting to a deployed site.
'use strict';
const path=require('node:path');
const {chromium,webkit}=require('playwright');

module.exports=async function openTestApp(t){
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
  return {page,errors,unlock};
};
