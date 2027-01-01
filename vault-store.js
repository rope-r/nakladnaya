/* A single encrypted writer. Plaintext exists only in the unlocked page realm. */
(function(root){
 'use strict';
 const C=root.JaanCrypto,DB='jaan-private-vault-v1',STORE='records',LEGACY_DB='jaan-photo-store-v1';
 const sensitive=k=>/^(jaan-|invoice-calc-)/.test(k);
 // Read only the requested records in one snapshot. Listing keys never copies
 // the image payloads into the calculator before the user has unlocked it.
 async function records(names){
  const db=await database();
  try{
   return await new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE),store=tx.objectStore(STORE);
    const requests=names?names.map(name=>store.get(name)):[store.getAllKeys()];
    tx.oncomplete=()=>resolve(requests.map(request=>request.result));
    tx.onabort=()=>reject(tx.error||Error('Не удалось прочитать хранилище'));
   });
  }finally{db.close()}
 }
 function database(name=DB,store=STORE){return new Promise((resolve,reject)=>{const req=indexedDB.open(name,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(store))req.result.createObjectStore(store)};req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result)})}
 async function readAll(name=DB,store=STORE){const db=await database(name,store);return new Promise((resolve,reject)=>{const out=new Map(),tx=db.transaction(store),req=tx.objectStore(store).openCursor();req.onsuccess=()=>{const cur=req.result;if(cur){out.set(String(cur.key),cur.value);cur.continue()}};tx.oncomplete=()=>{db.close();resolve(out)};tx.onerror=()=>{db.close();reject(tx.error)}})}
 async function commit(changes,expectedSeq){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite'),s=tx.objectStore(STORE),r=s.get('state');let conflict=false;r.onsuccess=()=>{if(expectedSeq!==undefined&&(r.result?.seq||0)!==expectedSeq){conflict=true;tx.abort();return}for(const [k,v]of changes){if(v===undefined)s.delete(k);else s.put(v,k)}};tx.oncomplete=()=>{db.close();resolve()};tx.onabort=tx.onerror=()=>{db.close();reject(conflict?Error('База открыта в другом окне. Закройте его и повторите.'):tx.error||Error('Не удалось сохранить данные'))}})}
 async function clearLegacyStore(name,store){const db=await database(name,store);return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).clear();tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)}})}
 class VaultStore{
  constructor(onError=()=>{}){this.onError=onError;this.kv=new Map();this.photos=new Map();this.photoChanges=new Set();this.seq=0;this.serial=Promise.resolve();this.dirty=false;this.timer=null;this.active=false;this.failed=null;this.raw=null;this.cryptoKey=null;this.header=null;this.released=null}
  static async exists(){const [header]=await records(['header']);return !!header}
  async acquire(){if(!navigator.locks)return;await new Promise((resolve,reject)=>{navigator.locks.request('jaan-private-vault-writer',{ifAvailable:true},async lock=>{if(!lock){reject(Error('Закройте другое окно калькулятора и повторите.'));return}resolve();await new Promise(done=>this.released=done)}).catch(reject)})}
  release(){this.released?.();this.released=null}
  async create(code,recoveryText){await this.acquire();try{
   if(await VaultStore.exists())throw Error('Защита уже настроена. Перезагрузите приложение.');
   this.raw=C.bytes(32);this.cryptoKey=await C.key(this.raw);this.header={format:'jaan-private-vault-v1',access:await C.access(this.raw,code,recoveryText),legacyCleanupPending:true};
   for(let i=0;i<root.localStorage.length;i++){const k=root.localStorage.key(i);if(sensitive(k))this.kv.set(k,root.localStorage.getItem(k))}
   this.kv.set('jaan-local-recovery-card-v1',recoveryText);
   this.photos=await readAll(LEGACY_DB,'photos');this.photos=new Map([...this.photos].filter(([,v])=>typeof v==='string'&&/^data:image\//.test(v)));
   const excel=await readAll('jaan-excel-safety-v1','snapshots');if(excel.has('latest'))this.kv.set('jaan-excel-safety-encrypted-v1',JSON.stringify(excel.get('latest')));
   const id=this.header.access.id,changes=[['header',this.header],['state',{seq:1,box:await C.seal(this.cryptoKey,Object.fromEntries(this.kv),'jaan-local-state-v1|'+id)}]];
   for(const [k,v]of this.photos)changes.push(['photo:'+k,await C.seal(this.cryptoKey,v,'jaan-local-photo-v1|'+id+'|'+k)]);
   await commit(changes,0);this.seq=1;
   const verify=await readAll();await C.open(this.cryptoKey,verify.get('state').box,'jaan-local-state-v1|'+id);
   for(const [k]of this.photos)await C.open(this.cryptoKey,verify.get('photo:'+k),'jaan-local-photo-v1|'+id+'|'+k);
   await this.cleanupLegacy();this.active=true;
  }catch(e){this.release();this.forget();throw e}}
  async cleanupLegacy(){if(!this.header.legacyCleanupPending)return;const keys=[];for(let i=0;i<root.localStorage.length;i++){const k=root.localStorage.key(i);if(sensitive(k))keys.push(k)}for(const k of keys)root.localStorage.removeItem(k);await clearLegacyStore(LEGACY_DB,'photos');await clearLegacyStore('jaan-excel-safety-v1','snapshots');this.header={...this.header,legacyCleanupPending:false};await commit([['header',this.header]])}
  async unlock(text,recovery=false){await this.acquire();try{
   const [header,state]=await records(['header','state']);
   if(header?.format!=='jaan-private-vault-v1')throw Error('Защита ещё не настроена');
   const raw=await C.unlock(header.access,text,recovery),k=await C.key(raw);
   if(!state)throw Error('Зашифрованная база не найдена');
   const kv=await C.open(k,state.box,'jaan-local-state-v1|'+header.access.id);
   this.raw=raw;this.cryptoKey=k;this.header=header;this.seq=state.seq;this.kv=new Map(Object.entries(kv));
   this.photos=new Map();this.photoLoad={key:k,id:header.access.id};
   await this.cleanupLegacy();this.active=true;
  }catch(e){this.release();this.forget();throw e}}
  async preparePhotos(){
   this.assert();
   const job=this.photoLoad;
   if(!job)return;
   job.promise??=this.readPhotos(job);
   await job.promise;
   if(this.cryptoKey!==job.key)throw Error('Данные заблокированы');
  }
  async readPhotos(job){
   const check=()=>{if(!this.active||job!==this.photoLoad)throw Error('Данные заблокированы')};
   const [keys]=await records(),names=keys.filter(name=>String(name).startsWith('photo:'));
   const photos=new Map();
   // Bound peak memory and yield to the UI between IndexedDB transactions.
   for(let start=0;start<names.length;start+=8){
    check();
    const batch=names.slice(start,start+8),boxes=await records(batch);
    check();
    const values=await Promise.all(boxes.map((box,i)=>C.open(job.key,box,'jaan-local-photo-v1|'+job.id+'|'+batch[i].slice(6))));
    batch.forEach((name,i)=>photos.set(name.slice(6),values[i]));
   }
   check();
   this.photos=photos;
   this.photoLoad=null;
  }
  assert(){if(!this.active)throw Error('Данные заблокированы')}
  changed(){this.assert();this.dirty=true;clearTimeout(this.timer);this.timer=setTimeout(()=>this.flush().catch(()=>{}),70)}
  get storage(){const self=this;return {getItem(k){self.assert();return self.kv.get(String(k))??null},setItem(k,v){self.assert();k=String(k);v=String(v);if(self.kv.get(k)!==v){self.kv.set(k,v);self.changed()}},removeItem(k){self.assert();if(self.kv.delete(String(k)))self.changed()},key(i){self.assert();return [...self.kv.keys()][i]??null},get length(){return self.kv.size}}}
  async photoGet(k){if(this.photoLoad)await this.preparePhotos();this.assert();return this.photos.get(String(k))||''}
  async photoSet(k,v){if(this.photoLoad)await this.preparePhotos();this.assert();k=String(k);if(v)this.photos.set(k,String(v));else this.photos.delete(k);this.photoChanges.add(k);this.changed();await this.flush()}
  async prunePhotos(keep){
   if(this.photoLoad)await this.preparePhotos();
   this.assert();
   let removed=false;
   for(const k of this.photos.keys())if((k.startsWith('product:')||k.startsWith('cloud:')&&k.includes('/products/'))&&!keep.has(k)){
    this.photos.delete(k);this.photoChanges.add(k);removed=true;
   }
   if(removed){this.changed();await this.flush()}
  }
  flush(){clearTimeout(this.timer);const work=async()=>{if(!this.active||!this.dirty)return;const kv=Object.fromEntries(this.kv),photos=[...this.photoChanges].map(k=>[k,this.photos.get(k)]),expected=this.seq,k=this.cryptoKey,id=this.header.access.id;this.dirty=false;this.photoChanges.clear();try{
    const changes=[['state',{seq:expected+1,box:await C.seal(k,kv,'jaan-local-state-v1|'+id)}]];for(const [pk,v]of photos)changes.push(['photo:'+pk,v?await C.seal(k,v,'jaan-local-photo-v1|'+id+'|'+pk):undefined]);await commit(changes,expected);this.seq=expected+1;this.failed=null;
   }catch(e){this.dirty=true;photos.forEach(([pk])=>this.photoChanges.add(pk));this.failed=e;this.onError(e);throw e}};
   const next=this.serial.catch(()=>{}).then(work);this.serial=next;return next;
  }
  async drain(){do{await this.flush()}while(this.dirty)}
  async changeCode(code){this.assert();await this.drain();const header={...this.header,access:await C.recode(this.header.access,this.raw,code)};this.assert();await this.drain();this.assert();const expected=this.seq,box=await C.seal(this.cryptoKey,Object.fromEntries(this.kv),'jaan-local-state-v1|'+header.access.id);this.assert();await commit([['header',header],['state',{seq:expected+1,box}]],expected);this.header=header;this.seq=expected+1}
  async changeRecovery(text){this.assert();await this.drain();const header={...this.header,access:await C.renewRecovery(this.header.access,this.raw,text)};this.assert();await this.drain();this.assert();const expected=this.seq,kv=Object.fromEntries(this.kv);kv['jaan-local-recovery-card-v1']=text;const box=await C.seal(this.cryptoKey,kv,'jaan-local-state-v1|'+header.access.id);this.assert();await commit([['header',header],['state',{seq:expected+1,box}]],expected);this.header=header;this.seq=expected+1;this.kv.set('jaan-local-recovery-card-v1',text)}
  async encryptedBackup(){this.assert();await this.drain();return {format:'jaan-encrypted-backup-v1',version:'13.1.2',records:Object.fromEntries(await readAll())}}
  async restoreBackup(data,secret,recovery=true){this.assert();const session=this.cryptoKey;if(data?.format!=='jaan-encrypted-backup-v1')throw Error('Неверный формат копии');const source=data.records,header=source?.header;if(!header?.access||!source.state)throw Error('Копия неполная');const raw=await C.unlock(header.access,secret,recovery),k=await C.key(raw),kv=await C.open(k,source.state.box,'jaan-local-state-v1|'+header.access.id),photos=new Map();for(const [name,box]of Object.entries(source))if(name.startsWith('photo:')){const pk=name.slice(6);photos.set(pk,await C.open(k,box,'jaan-local-photo-v1|'+header.access.id+'|'+pk))}
   // A verified, full backup can replace even an unreadable local photo.
   // In that case enumerate the keys without decrypting the broken records.
   const pending=this.photoLoad;
   let unreadable=[];
   if(pending){
    try{await this.preparePhotos()}
    catch(error){
     if(this.cryptoKey!==session)throw error;
     const [keys]=await records();
     unreadable=keys.filter(name=>String(name).startsWith('photo:')).map(name=>name.slice(6));
    }
   }
   this.assert();
   if(this.cryptoKey!==session)throw Error('Данные заблокированы');
   // Preserve this device's lock credentials, re-encrypt every restored record.
   const oldKv=this.kv,oldPhotos=this.photos,oldLoad=this.photoLoad;
   this.kv=new Map(Object.entries(kv));
   this.kv.delete('jaan-local-recovery-card-v1');
   if(oldKv.has('jaan-local-recovery-card-v1'))this.kv.set('jaan-local-recovery-card-v1',oldKv.get('jaan-local-recovery-card-v1'));
   this.kv.set('jaan-device-id',oldKv.get('jaan-device-id')||C.b64(C.bytes(18)));
   if(oldKv.has('jaan-device-name'))this.kv.set('jaan-device-name',oldKv.get('jaan-device-name'));
   this.photos=photos;
   this.photoLoad=null;
   const previousChanges=new Set(this.photoChanges);
   for(const pk of [...unreadable,...oldPhotos.keys(),...photos.keys()])this.photoChanges.add(pk);
   this.changed();
   try{await this.drain()}
   catch(e){
    this.kv=oldKv;this.photos=oldPhotos;this.photoLoad=oldLoad;this.photoChanges=previousChanges;this.dirty=true;
    throw e;
   }
  }
  forget(){clearTimeout(this.timer);this.photoLoad=null;this.raw?.fill(0);this.raw=null;this.cryptoKey=null;this.kv.clear();this.photos.clear();this.photoChanges.clear();this.active=false;this.release()}
 }
 root.JaanVaultStore=VaultStore;
})(globalThis);
