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
  const part = async (h, base) => { let b = await get('parts', h); if (!b) { let r = null; for (let i = 0; !r; i++) try { r = await fetch(new URL('d/' + h, base)); } catch (e) { if (i > 1) throw e; await new Promise(ok => setTimeout(ok, 400)); } if (!r.ok) throw Error('part ' + r.status); b = await r.arrayBuffer(); await put('parts', h, b); } return b; };
  // 組出一首歌的完整網頁。root＝回到歌單的相對路徑
  async function page(s, key, base, root, all) {
    const acc = s.kind === 'acc', sib = all.filter(x => x.group === s.group).length;
    const ver = `<div id="appVer"><b class="${s.inst}${acc ? ' acc' : ''}">${s.inst === 'p' ? '鋼琴' : '吉他'}${acc ? '伴奏' : '演奏'}${s.level ? '・' + s.level : ''}</b><span>${acc ? '只彈和弦，旋律用唱的' : '旋律也彈出來，不用唱'}</span>${sib > 1 ? `<a href="${root}#v=${s.group}" onclick="event.preventDefault();location.replace(this.href)">換版本</a>` : ''}</div>`;
    const top = `<link rel="manifest" href="${root}manifest.webmanifest"><meta name="theme-color" content="#1d5551"><style>header{position:relative;padding-left:46px!important}#appBack{position:absolute;left:2px;top:0;bottom:0;margin:auto;display:grid;place-items:center;width:44px;height:44px;max-height:100%;border-radius:8px;color:inherit}#appBack svg{width:26px;height:26px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}#appVer{flex:none;display:flex;align-items:center;gap:10px;min-height:36px;padding:0 12px;background:#123b38;color:#dcefe9;font-size:13px;line-height:1.3}#appVer b{flex:none;padding:3px 9px;border-radius:6px;background:#efc36f;color:#2a120a}#appVer b.p{background:#ffd34d;color:#1a1e3c}#appVer b.acc{background:none;color:#ffe09a;box-shadow:inset 0 0 0 1.5px #ffe09a}#appVer span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#appVer a{flex:none;color:#fff6e0;font-weight:700;padding:8px 0 8px 10px;text-underline-offset:3px}#app:fullscreen #appVer,#app.fill #appVer,.big #appVer{display:none}@media(min-width:761px) and (min-height:600px){#ctl #secs:has(button:nth-child(8)){flex-basis:100%;overflow-x:auto}#ctl #secs:has(button:nth-child(8)) button{flex:1 0 auto;padding:0 7px}}@media(max-width:760px) and (orientation:portrait){#mid #stage{flex-basis:265px!important}}@media(max-height:480px){#appVer{min-height:26px;font-size:12px}#appVer b{padding:1px 8px}#appVer a{padding-block:3px}}</style>`;
    const back = `<a id="appBack" href="${root}" aria-label="回到歌單" onclick="if(history.length>1&&document.referrer.split('?')[0]===this.href&&!document.referrer.includes('?s=')){event.preventDefault();history.back()}"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a>`;
    const h = (await Promise.all(s.html.map(async x => open(await part(x, base), key)))).join('');
    const words = s.ly ? `<script>(${SEED})(${JSON.stringify(s.group)},${JSON.stringify(s.ly).replace(/</g, '\\u003c')})</script>` : '';
    // 歌的頁面也要同步。備用開法（?s=）沿用首頁載入過的程式
    const cloud = `<script>(async()=>{const l=f=>new Promise((o,n)=>{const s=document.createElement('script');s.src='${root}'+f;s.onload=o;s.onerror=n;document.head.append(s)});if(typeof Core==='undefined')await l('core.js');if(typeof Sync==='undefined')await l('sync.js');const g='${s.group || s.id}';Sync.start({news:k=>{if(!k.some(x=>x==='lyrics-text-'+g||x==='lyrics-tap-'+g))return;const p=document.getElementById('play');if(document.querySelector('#lyA span,dialog[open]')||/暫停|停止/.test(p?p.textContent+p.getAttribute('aria-label'):''))return;location.reload()}})})().catch(()=>{})</script>`;
    // 剛打開時網路太慢、或分頁一直開著，也要換到新版：過幾秒和切回來時各問一次，沒在播放、沒開視窗才重開
    const self = `<script>(()=>{if(!/\\/s\\/[\\w-]+\\/(index\\.html)?$/.test(location.pathname)||!navigator.serviceWorker?.controller)return;let used=false;for(const t of['pointerdown','keydown'])addEventListener(t,()=>{used=true},{capture:true,once:true});const idle=()=>{const p=document.getElementById('play');return!document.hidden&&!document.querySelector('dialog[open]')&&!/暫停|停止/.test(p?p.textContent+p.getAttribute('aria-label'):'')},ask=async first=>{if(!idle())return;try{const r=await fetch('sha');if(r.ok&&await r.text()!=='${s.sha}'&&idle()&&!(first&&used))location.reload()}catch(e){}};setTimeout(ask,4000,true);document.addEventListener('visibilitychange',()=>ask(false))})()</script>`;
    return h.replace('</head>', () => top + words + '</head>').replace(/<\/body>|$/, m => cloud + self + m).replace(/<header>/, m => m + back).replace('</header>', m => m + ver);
  }
  // 打包在歌單裡的歌詞：這台沒有才放進去；自己貼過、調過的不動（app 記號＝還是我們放的那份，才會跟著更新）
  const SEED = `(g,d)=>{const k='lyrics-text-'+g;let m=null;try{m=JSON.parse(localStorage.getItem(k))}catch(e){}if(!(m&&m.text)||(m.app&&d.ts>m.ts))try{localStorage.setItem(k,JSON.stringify({text:d.text,ts:d.ts,app:1}))}catch(e){}}`;
  const seed = (0, eval)(SEED);
  return { page, seed, get, put, keys, drop, derive, open, part, norm };
})();
