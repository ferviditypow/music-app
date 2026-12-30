/* 手機資料庫（IndexedDB）和解密。index.html 與 sw.js 共用。
   不用 Cache Storage 存：同網域的別的網頁更新時可能把它整個清掉。 */
const Core = (() => {
  let dbp;
  const db = () => dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('music-app', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('parts'); r.result.createObjectStore('web'); };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; ok(r.result); };
    r.onerror = () => { dbp = null; no(r.error); };
  });
  const run = async (st, mode, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(st, mode), q = f(t.objectStore(st)); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); }); };
  const get = (st, k) => run(st, 'readonly', s => s.get(k)), put = (st, k, v) => run(st, 'readwrite', s => s.put(v, k));
  const keys = st => run(st, 'readonly', s => s.getAllKeys()), drop = (st, ks) => run(st, 'readwrite', s => { for (const k of ks) s.delete(k); });
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  async function derive(pass) {
    const enc = new TextEncoder(), m = await crypto.subtle.importKey('raw', enc.encode(norm(pass)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('music-app/v1'), iterations: 300000 }, m, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  }
  // 檔案格式：12 位元組 IV ＋ AES-GCM 密文，解開後是 gzip
  async function open(buf, key) {
    const z = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
    return new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  const part = async (h, base) => { let b = await get('parts', h); if (!b) { const r = await fetch(new URL('d/' + h, base)); if (!r.ok) throw Error('part ' + r.status); b = await r.arrayBuffer(); await put('parts', h, b); } return b; };
  // 組出一首歌的完整網頁。root＝回到歌單的相對路徑
  async function page(s, key, base, root) {
    const top = `<link rel="manifest" href="${root}manifest.webmanifest"><meta name="theme-color" content="#1d5551"><style>header{position:relative;padding-left:46px!important}#appBack{position:absolute;left:2px;top:0;bottom:0;margin:auto;display:grid;place-items:center;width:44px;height:44px;max-height:100%;border-radius:8px;color:inherit}#appBack svg{width:26px;height:26px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}</style>`;
    const back = `<a id="appBack" href="${root}" aria-label="回到歌單" onclick="if(history.length>1&&document.referrer.split('?')[0]===this.href&&!document.referrer.includes('?s=')){event.preventDefault();history.back()}"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a>`;
    const h = (await Promise.all(s.html.map(async x => open(await part(x, base), key)))).join('');
    return h.replace('</head>', () => top + '</head>').replace(/<header>/, m => m + back);
  }
  return { page, get, put, keys, drop, derive, open, part, norm };
})();
