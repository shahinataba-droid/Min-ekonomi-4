// Dedicated app shell. Never cache financial data or Google requests.
const CACHE="min-ekonomi4-shell-6.0.0";
const ROOT=new URL(self.registration.scope);
const assets=["./","./index.html","./manifest.webmanifest","./me-v4-icon-192.webp","./me-v4-icon-512.webp","./DMSans_700Bold.woff","./Inter_400Regular.woff","./Inter_700Bold.woff","./Lora_700Bold.woff","./hybrid.css","./icons.js","./lake.webp","./planbok.svg","./six.css","./stuga.svg"].map(p=>new URL(p,ROOT).href);
self.addEventListener("install",event=>event.waitUntil(caches.open(CACHE).then(c=>c.addAll(assets.map(url=>new Request(url,{cache:"reload"})))).then(()=>self.skipWaiting())));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("min-ekonomi4-shell-")&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",event=>{
 const req=event.request,u=new URL(req.url);
 if(req.method!=="GET"||u.origin!==ROOT.origin||!u.pathname.startsWith(ROOT.pathname))return;
 const canonical=new URL(u.pathname,u.origin).href;
 if(!assets.includes(canonical))return;
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE);
  try{const res=await fetch(req);if(res.ok&&res.type==="basic")await cache.put(canonical,res.clone());return res;}
  catch(e){const hit=await cache.match(canonical);if(hit)return hit;throw e;}
 })());
});
