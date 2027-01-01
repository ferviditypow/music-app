/* 離線用的 service worker。
   外殼檔案：有網路先拿最新版，沒網路用手機裡的。
   s/<歌>/…：這些網址在網站上不存在，由這裡從手機裡的加密資料解開後組成頁面。 */
const VERSION = '84e375e1d0', SHELL = ["./", "core.js", "sync.js", "manifest.webmanifest", "icons/192.png", "icons/512.png"];
importScripts('core.js?v=' + VERSION);
const BASE = self.registration.scope;
const pack = async r => ({ body: await r.blob(), type: r.headers.get('content-type') || '' });
const unpack = v => new Response(v.body, { headers: v.type ? { 'content-type': v.type } : {} });
const timeout = ms => new Promise((_, no) => setTimeout(() => no(Error('timeout')), ms));

self.addEventListener('install', e => e.waitUntil((async () => {
  for (const f of SHELL) { const r = await fetch(new Request(new URL(f, BASE), { cache: 'reload' })); if (!r.ok) throw Error(f); await Core.put('web', new URL(f, BASE).href, await pack(r)); }
  self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  await self.clients.claim();
  // 2027-01-01 以前的離線程式不會替歌曲頁檢查新版：換上這一版時，把開著的歌曲頁重開一次（只做這一次）
  if (await Core.get('kv', 'selfcheck')) return; await Core.put('kv', 'selfcheck', 1);
  for (const c of await self.clients.matchAll({ type: 'window' })) if (c.url.startsWith(BASE + 's/')) c.navigate(c.url).catch(() => { });
})()));

// 歌曲頁也要自己換新版：問網站的歌單，這首有變就把它的檔案全部存好，再只換裝置歌單裡的這一筆。
// ver 不動，其他歌由首頁照常更新，沒網路時才不會缺檔
const served = {};
async function check(id, key) {
  const r = await fetch(new URL('d/index', BASE), { cache: 'no-cache' }); if (!r.ok) throw Error('index');
  const n = JSON.parse(await Core.open(await r.arrayBuffer(), key)), s = n.songs.find(x => x.id === id), same = x => x && JSON.stringify(x) === JSON.stringify(s); if (!s) return null;
  if (same((await Core.get('kv', 'index')).songs.find(x => x.id === id))) return null;
  const need = [...new Set([...s.html, ...Object.values(s.files)])]; await Promise.all(need.map(h => Core.part(h, BASE)));
  const idx = await Core.get('kv', 'index'), i = idx.songs.findIndex(x => x.id === id); if (i < 0) return null;      // 下載時首頁可能已經換過歌單，重讀一次再寫
  if (!same(idx.songs[i])) { idx.songs[i] = s; idx.parts = [...new Set([...idx.parts, ...need])]; await Core.put('kv', 'index', idx); }
  return idx;
}

const home = () => Response.redirect(BASE, 302);
async function song(id, file, again, ev) {
  try {
    let [key, idx] = await Promise.all([Core.get('kv', 'key'), Core.get('kv', 'index')]);
    if (key && idx && !again && (!file || file === 'sha')) {
      const q = check(id, key).catch(() => null); ev.waitUntil(q);
      idx = await Promise.race([q, timeout(file ? 60000 : 2500)]).catch(() => null) || idx;     // 連不上或太慢就先開存好的，背景存好後頁面自己會換
    }
    const s = key && idx && ((file && file !== 'sha' && served[id]) || idx.songs.find(x => x.id === id)); if (s && !file) served[id] = s;
    if (!s) return file ? Response.error() : home();
    if (file === 'sha') return new Response(s.sha, { headers: { 'cache-control': 'no-store' } });
    const text = async h => Core.open(await Core.part(h, BASE), key);
    if (file) return s.files[file] ? new Response(await text(s.files[file]), { headers: { 'content-type': 'text/javascript; charset=utf-8' } }) : new Response('', { status: 404 });
    const h = await Core.page(s, key, BASE, '../../', idx.songs);
    return new Response(h, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (err) {
    // 存到一半剛好遇到改版：舊檔案網站上已經沒有了，改用新歌單再試一次
    if (!again) try { const r = await fetch(new URL('d/index', BASE), { cache: 'no-cache' }); if (r.ok) { await Core.put('kv', 'index', JSON.parse(await Core.open(await r.arrayBuffer(), await Core.get('kv', 'key')))); return song(id, file, true, ev); } } catch (e) { }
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
  if (m) { e.respondWith(song(m[1], m[2] === 'index.html' ? '' : m[2], false, e)); return; }
  if (path.startsWith('d/')) return;                        // 加密資料由頁面自己存
  const k = BASE + (path === 'index.html' ? '' : path);
  e.respondWith((async () => {
    try { const r = await Promise.race([fetch(u.href, { cache: 'no-cache' }), timeout(4000)]); if (r.ok) e.waitUntil(pack(r.clone()).then(v => Core.put('web', k, v)).catch(() => { })); return r; }
    catch (_) { const hit = await Core.get('web', k).catch(() => null); return hit ? unpack(hit) : q.mode === 'navigate' ? home() : Response.error(); }
  })());
});
