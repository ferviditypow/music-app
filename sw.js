/* 離線用的 service worker。
   外殼檔案：有網路先拿最新版，沒網路用手機裡的。
   s/<歌>/…：這些網址在網站上不存在，由這裡從手機裡的加密資料解開後組成頁面。 */
const VERSION = 'fd98466592', SHELL = ["./", "core.js", "sync.js", "manifest.webmanifest", "icons/192.png", "icons/512.png"];
importScripts('core.js?v=' + VERSION);
const BASE = self.registration.scope;
const pack = async r => ({ body: await r.blob(), type: r.headers.get('content-type') || '' });
const unpack = v => new Response(v.body, { headers: v.type ? { 'content-type': v.type } : {} });
const timeout = ms => new Promise((_, no) => setTimeout(() => no(Error('timeout')), ms));

self.addEventListener('install', e => e.waitUntil((async () => {
  for (const f of SHELL) { const r = await fetch(new Request(new URL(f, BASE), { cache: 'reload' })); if (!r.ok) throw Error(f); await Core.put('web', new URL(f, BASE).href, await pack(r)); }
  self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

const home = () => Response.redirect(BASE, 302);
async function song(id, file, again) {
  try {
    const [key, idx] = await Promise.all([Core.get('kv', 'key'), Core.get('kv', 'index')]), s = key && idx && idx.songs.find(x => x.id === id);
    if (!s) return file ? Response.error() : home();
    const text = async h => Core.open(await Core.part(h, BASE), key);
    if (file) return s.files[file] ? new Response(await text(s.files[file]), { headers: { 'content-type': 'text/javascript; charset=utf-8' } }) : new Response('', { status: 404 });
    const h = await Core.page(s, key, BASE, '../../', idx.songs);
    return new Response(h, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (err) {
    // 存到一半剛好遇到改版：舊檔案網站上已經沒有了，改用新歌單再試一次
    if (!again) try { const r = await fetch(new URL('d/index', BASE), { cache: 'no-cache' }); if (r.ok) { await Core.put('kv', 'index', JSON.parse(await Core.open(await r.arrayBuffer(), await Core.get('kv', 'key')))); return song(id, file, true); } } catch (e) { }
    return new Response('<!DOCTYPE html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:18px/1.7 sans-serif;padding:32px 20px;background:#fff7e8;color:#2a120a"><p>這首歌還沒下載完，請連上網路後再打開。</p><p><a href="../../" style="color:#1d5551">回到歌單</a></p>', { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
}
self.addEventListener('fetch', e => {
  const q = e.request, u = new URL(q.url); if (q.method !== 'GET') return;
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith((async () => { const hit = await Core.get('web', u.href).catch(() => null); if (hit) return unpack(hit);
      const r = await fetch(u.href, { mode: 'cors', credentials: 'omit' }); if (r.ok) e.waitUntil(pack(r.clone()).then(v => Core.put('web', u.href, v)).catch(() => { })); return r; })().catch(() => Response.error())); return;
  }
  if (!u.href.startsWith(BASE)) return;
  const path = u.pathname.slice(new URL(BASE).pathname.length), m = path.match(/^s\/([\w-]+)\/(.*)$/);
  if (m) { e.respondWith(song(m[1], m[2] === 'index.html' ? '' : m[2])); return; }
  if (path.startsWith('d/')) return;                        // 加密資料由頁面自己存
  const k = BASE + (path === 'index.html' ? '' : path);
  e.respondWith((async () => {
    try { const r = await Promise.race([fetch(u.href, { cache: 'no-cache' }), timeout(4000)]); if (r.ok) e.waitUntil(pack(r.clone()).then(v => Core.put('web', k, v)).catch(() => { })); return r; }
    catch (_) { const hit = await Core.get('web', k).catch(() => null); return hit ? unpack(hit) : q.mode === 'navigate' ? home() : Response.error(); }
  })());
});
