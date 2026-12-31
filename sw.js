const CACHE_PREFIX='jaan-v13-1-1-';
const scope=new URL(self.registration.scope);
const scopeKey=encodeURIComponent(scope.pathname);
const CACHE=CACHE_PREFIX+scopeKey;
const ASSETS=['./mobile.css','./workspace.js','./labels.js','./scan.js','./reports.js','./vendor/zxing-browser.min.js','./vendor/JsBarcode.code128.min.js','./viewport.js','./vault-cloud.js','./app-display.js','./','./app.html','./app-gate.js','./app-security.js','./vault-crypto.js','./vault-store.js','./vault-shell.js','./vault.css?v=13.1.1','./icon-ios27-180.png','./icon-ios27-192.png','./icon-ios27-512.png','./index.html','./manifest.webmanifest','./icon.svg','./catalog-pdf.js','./warehouse-excel.js','./warehouse-excel-worker.js','./warehouse-excel-ui.js','./vendor/xlsx.mini.min.js','./vendor/pdf-lib.min.js','./vendor/fontkit.umd.min.js','./fonts/LiberationSans-Regular.ttf','./fonts/LiberationSans-Bold.ttf'];
// Generated for each release by .github/tools/offline.py. Keep inside the worker
// so a changed asset also changes the worker script seen by installed browsers.
const INTEGRITY={
  "./mobile.css": "sha256-fFV/7dOC+QsR3ZNtKts0+C/bA5Y8hjTmN1UB1LrZqzY=",
  "./workspace.js": "sha256-gMwnGiPykr2r84He2YPOvlP6vAY5WNnyqlAb4fMJ5xE=",
  "./labels.js": "sha256-Gd2OhaYQpehUgPliSbv+0weB2ki0Y6kPtzBygZpSOOs=",
  "./scan.js": "sha256-OO8fYHkD2ReHgzDJTzJ8cdtqjgr0GLKDUZhsRt7f578=",
  "./reports.js": "sha256-gJeX2ocKf6Fl7lqSErukZ0S4CCdmm5VfNGtgOd4Rt2M=",
  "./vendor/zxing-browser.min.js": "sha256-ta09+SBzjKety3RQjX5raluQJJk/uaDHAtoa2JZOygc=",
  "./vendor/JsBarcode.code128.min.js": "sha256-6GrLSCRI1LLaq6IguMbHu7DZU80euyWKqvRTjwuxkrg=",
  "./viewport.js": "sha256-r7AohJ53JFVWS+G5yVz/YJHPEBzsJnwovNs52YHyoAQ=",
  "./vault-cloud.js": "sha256-bSqGjabYHgfgYir4j6tfkQZTbeUpA7Clgz+U+bipYPo=",
  "./app-display.js": "sha256-2CctQA2r9szqujtWRf1efQ5w4I99EiL15eVASygcSvk=",
  "./": "sha256-Ct2xKLJ2rGwLiVk0zg05z0x71WzK5+8KFZIdsCpicLo=",
  "./app.html": "sha256-4y0zKFdBH1Y5E1pNBtRgha10gYgGHgnwYGzC2TV3fas=",
  "./app-gate.js": "sha256-zg1my+3/rQDQI1BzaUt24pR219i8Ccw/Cibp+joUwlw=",
  "./app-security.js": "sha256-W3PpN9WHh96H0IL9+pExGVyPbZsjQEMFcE70G0K7lp8=",
  "./vault-crypto.js": "sha256-yaDhtpHgHEmR8DTTSnI10EYxiO/Y0q1QYS+UaUfdmSs=",
  "./vault-store.js": "sha256-oZtAgQFNl4nM+jDhvlD8my6fwKzeSpEEG7rdvZSyx60=",
  "./vault-shell.js": "sha256-j2kfCdPdAGSJLXytSgwaaHvJOzkCtgMSmFuX8MX6QaU=",
  "./vault.css?v=13.1.1": "sha256-Xs0pUxL2GcX+cLsDJpD9Lkkp0KyOR+m7Zw0zSKiXBLk=",
  "./icon-ios27-180.png": "sha256-EI7ADozi0euMs2pujD8Emy0uYIYdfCYMMteysSWUAZU=",
  "./icon-ios27-192.png": "sha256-TJ2wIPTHx2vOrB0/gEYPQ0PjhgNPRLFbivF1zzpcMb0=",
  "./icon-ios27-512.png": "sha256-QBF6AutyTpuNainCnGj1x4DqfrSZeW1vs73gESJAzHg=",
  "./index.html": "sha256-Ct2xKLJ2rGwLiVk0zg05z0x71WzK5+8KFZIdsCpicLo=",
  "./manifest.webmanifest": "sha256-KQyqjo8nHEbAR1X2LvGH5YDAkPN/IUJlvQ9QoW5Sg7w=",
  "./icon.svg": "sha256-xAFQv7Z26ygwgTe1yGHErCgMEhlQBapvxPUSNOYUXkI=",
  "./catalog-pdf.js": "sha256-78nRbN8rGB2BGyy+rR6clPja/qyixabB12/8duljEpA=",
  "./warehouse-excel.js": "sha256-CSOGh+m98qX66Bqfe3DtI9q6TJOiUyLx+OtLPwvhVss=",
  "./warehouse-excel-worker.js": "sha256-Gt5Wt7wqlVOoW1kx3wmW2Jy87QRYY/BS/4wsY0VQ87M=",
  "./warehouse-excel-ui.js": "sha256-JYkmouhwIiRWBaf9vqD30ZjjaxwXE3PvSL7r3sbevmo=",
  "./vendor/xlsx.mini.min.js": "sha256-DLNT+DDXKIOFSSyD0newWN3qxmTKUc8Tk6of0+K3CTk=",
  "./vendor/pdf-lib.min.js": "sha256-D5pcrQeUHwgmWGyU4InYm5GMRuXBfPLVo8b2ZuO8aU8=",
  "./vendor/fontkit.umd.min.js": "sha256-2N9WG5+6mOJPLlEw5AlIgJKBu7xVogxBI1nxoKXrNaY=",
  "./fonts/LiberationSans-Regular.ttf": "sha256-+Kzh+JKyvZ3BeSun8Jf6dYj4T+1IMhSA4E3lOQgoIh8=",
  "./fonts/LiberationSans-Bold.ttf": "sha256-NhxhuC1XXFw1/ZFX/aiwGUvPzQ2I6oUhpPtd1T0z3dw="
};
const urls=new Set(ASSETS.map(asset=>new URL(asset,scope).href));

self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    // A CDN can briefly serve a previous file with HTTP 200. One mismatched
    // response must fail the whole update and leave the working cache intact.
    const requests=ASSETS.map(asset=>{
      const integrity=INTEGRITY[asset];
      if(!integrity)throw Error('Missing offline digest: '+asset);
      return new Request(new URL(asset,scope),{cache:'reload',integrity});
    });
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const keys=await caches.keys();
    await Promise.all(keys.filter(key=>key.startsWith('jaan-')&&key!==CACHE).map(async key=>{
      // Versioned caches also encode their scope in their name. This removes
      // empty caches left behind by older workers while they were replaced.
      const versionedScope=/^jaan-v\d+-\d+-\d+-(.+)$/.exec(key)?.[1];
      if(versionedScope===scopeKey){
        await caches.delete(key);
        return;
      }
      const requests=await (await caches.open(key)).keys();
      // GitHub Pages projects can share an origin. Remove only caches
      // containing this app's entry page and no other project's entry page.
      const entryPages=requests.filter(request=>new URL(request.url).pathname.endsWith('/index.html'));
      if(entryPages.length===1&&entryPages[0].url===new URL('./index.html',scope).href)await caches.delete(key);
    }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET')return;
  let url=request.url;
  if(request.mode==='navigate'){
    const target=new URL(url);
    target.search='';
    if(urls.has(target.href))url=target.href;
  }
  if(!urls.has(url))return;
  event.respondWith((async()=>{
    return (await caches.match(url,{cacheName:CACHE}))||fetch(request);
  })());
});
