/* Weekender service worker: makes the web app installable, keeps the last page for offline opens,
   and shows push notifications (payload {title, body, url, tag}) and opens the app when one is tapped.
   No start_url in the manifest on purpose: the installed app opens the crew link it was added from. */
const SHELL='weekender-shell-v1';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 for(const k of await caches.keys())if(k!==SHELL)await caches.delete(k);
 await self.clients.claim();
})()));
/* Pages: network first, so every open gets the latest events; the saved copy is only for when there's no connection. */
self.addEventListener('fetch',e=>{
 const r=e.request;
 if(r.method!=='GET'||r.mode!=='navigate'||new URL(r.url).origin!==location.origin)return;
 e.respondWith((async()=>{
  try{const res=await fetch(r);if(res.ok&&res.type==='basic'){const c=await caches.open(SHELL);await c.put('shell',res.clone())}return res}
  catch(err){const hit=await caches.match('shell',{cacheName:SHELL});if(hit)return hit;throw err}
 })());
});
self.addEventListener('push',e=>{
 let d={};try{d=e.data?e.data.json():{}}catch(x){d={body:e.data?e.data.text():''}}
 e.waitUntil(self.registration.showNotification(d.title||'Weekender',{body:d.body||'',tag:d.tag||undefined,renotify:!!d.tag,
  icon:'icon-192.png',badge:'badge-96.png',data:{url:d.url||''}}));
});
self.addEventListener('notificationclick',e=>{
 e.notification.close();
 const want=e.notification.data&&e.notification.data.url;
 e.waitUntil((async()=>{
  const ws=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const w=ws.find(x=>new URL(x.url).pathname.startsWith(new URL(self.registration.scope).pathname));
  if(w){if(want&&'navigate' in w){try{await w.navigate(new URL(want,self.registration.scope).href)}catch(x){}}return w.focus()}
  return self.clients.openWindow(new URL(want||'./',self.registration.scope).href);
 })());
});
