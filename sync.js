/* 雲端同步：歌詞、對好的時間、練習紀錄、設定。每一項先在裝置上加密，再放到自己的 Supabase。
   連線資料和密鑰放在加密的歌單裡，解得開 App 的裝置才有。離線照樣用，連上再合併。
   狀態存在 IndexedDB kv/sync：rev＝看過的最新版號，base＝每一項上次和雲端一致時的內容。 */
const Sync = (() => {
  const MINE = /^(lyrics-[\w-]+|nolyrics-[\w-]+|guitar-[\w-]+|piano-fingering[\w-]*|music-app-(seen|only))$/, ok = k => MINE.test(k) && !k.endsWith('-draft');
  const ls = { get: k => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v) }, J = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }, un64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const pipe = async (b, S) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(S)).arrayBuffer());
  let cfg = null, keys = null, hook = {}, state = { t: 'wait' }, timer = 0, soon = 0, going = null, more = false;
  const tell = t => { state = { t, at: Date.now() }; hook.state?.(state); };
  async function ready() {
    const i = await Core.get('kv', 'index'); if (!i?.sync) return false; if (keys && cfg.token === i.sync.token) return true; cfg = i.sync; const raw = un64(cfg.enc);
    keys = { a: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']), h: await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), n: {} }; return true;
  }
  const name = async k => keys.n[k] ||= [...new Uint8Array(await crypto.subtle.sign('HMAC', keys.h, new TextEncoder().encode(k)))].slice(0, 16).map(x => x.toString(16).padStart(2, '0')).join('');
  async function seal(o) { const iv = crypto.getRandomValues(new Uint8Array(12)), z = await pipe(new TextEncoder().encode(JSON.stringify(o)), new CompressionStream('deflate-raw')), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys.a, z)), u = new Uint8Array(12 + c.length); u.set(iv); u.set(c, 12); return b64(u); }
  async function unseal(s) { const u = un64(s); return JSON.parse(new TextDecoder().decode(await pipe(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, keys.a, u.subarray(12)), new DecompressionStream('deflate-raw')))); }
  async function call(since, items) {
    const body = JSON.stringify({ t: cfg.token, since, items }), r = await fetch(cfg.url + '/rest/v1/rpc/music_sync_run', { method: 'POST', headers: { apikey: cfg.key, 'content-type': 'application/json' }, body, keepalive: body.length < 60000, signal: AbortSignal.timeout?.(20000) });
    if (!r.ok) throw Object.assign(Error('cloud ' + r.status), { status: r.status }); return r.json();
  }
  // 歌詞的新舊看裡面的 ts；空白的不能蓋掉有字的，除非是自己按過「清除」
  const age = (k, s) => { const d = J(s); return !d ? -1 : k.startsWith('lyrics-tap-') || d.text || d.off ? +d.ts || 0 : -1; };
  function pick(k, mine, mat, far, fat) {          // 兩邊都改過：回傳要留的那份
    if (k === 'music-app-seen') { const a = J(mine) || [], b = J(far) || [], l = mat >= fat ? [a, b] : [b, a]; return JSON.stringify([...new Set(l.flat())].slice(0, 12)); }
    if (k.startsWith('lyrics-')) return age(k, mine) > age(k, far) ? mine : far;
    return mat > fat ? mine : far;
  }
  const bury = (k, v) => { if (!/^lyrics-/.test(k) || age(k, v) < 1) return; const l = J(ls.get('music-app-old')) || []; l.unshift({ k, v, at: Date.now() }); try { ls.set('music-app-old', JSON.stringify(l.slice(0, 20))); } catch (e) { } };   // 被比較新的取代的歌詞，本機留一份
  async function once() {
    if (!await ready()) return; const s = await Core.get('kv', 'sync') || { rev: 0, base: {}, at: {} }, news = new Set();
    for (let n = 0; n < 4; n++) {
      for (const k in s.base) if (ls.get(k) === null) ls.set(k, s.base[k].v);                 // 被清掉的補回來
      const send = []; for (const k of Object.keys(localStorage).filter(ok)) { const v = ls.get(k), b = s.base[k]; if (v === b?.v || k.startsWith('lyrics-') && !b && age(k, v) < 0) continue; if (s.at[k]?.[0] !== v) s.at[k] = [v, b ? Date.now() : 0]; send.push({ k, v, rev: b?.rev || 0 }); }
      if (n && !send.length) break;
      if (send.length) await Core.put('kv', 'sync', s);                                      // 改的時間先記下來，離線很久再連上也分得出誰新
      const items = await Promise.all(send.slice(0, 200).map(async x => ({ k: await name(x.k), v: await seal({ k: x.k, v: x.v, at: s.at[x.k][1] }), rev: x.rev }))), r = await call(s.rev, items);
      for (const w of r.rows) {
        let d; try { d = await unseal(w.v); } catch (e) { continue; } if (!d || !ok(d.k) || typeof d.v !== 'string') continue; const { k, v } = d, mine = ls.get(k), b = s.base[k];
        if (mine !== v) { const keep = mine === null || mine === b?.v ? v : pick(k, mine, s.at[k]?.[1] || 0, v, d.at || 0); if (keep !== mine) { if (mine !== null && mine !== b?.v) bury(k, mine); ls.set(k, keep); news.add(k); } }
        s.base[k] = { v, rev: w.rev }; if (ls.get(k) === v) delete s.at[k];
      }
      s.rev = Math.max(s.rev, r.rev); await Core.put('kv', 'sync', s);
    }
    return [...news];
  }
  async function run() {
    if (going) { more = true; return going; }
    going = (async () => { do { more = false;
      try { const l = await (navigator.locks ? navigator.locks.request('music-app-sync', once) : once()); if (l) { tell('ok'); if (l.length) arrived(l); } }
      catch (e) { tell(e.status === 404 ? 'off' : e.status ? 'bad' : 'net'); } } while (more); })().finally(() => { going = null; }); return going;
  }
  function arrived(l) { const e = new CustomEvent('lyrics-sync', { cancelable: true, detail: { keys: l } }); dispatchEvent(e); if (!e.defaultPrevented) hook.news?.(l); }
  // 這一頁改了什麼：每秒看一次，有變就上傳；另外每 12 秒看看別台有沒有新的
  let last = '', beat = 0; const mark = () => { let s = ''; for (const k of Object.keys(localStorage).filter(ok).sort()) s += k + '\n' + ls.get(k) + '\n'; return s; };
  async function start(h = {}) {
    hook = h; if (!await ready().catch(() => false)) { tell('none'); return; }                    // 雲端還沒開通：什麼都不做
    clearInterval(timer); last = mark(); beat = 0; run();
    timer = setInterval(() => { if (document.hidden) return; const m = mark(); if (m !== last) { last = m; run(); beat = 0; } else if (++beat >= (state.t === 'ok' ? 12 : 30)) { beat = 0; run().then(() => { last = mark(); }); } }, 1000);
    if (!start.on) { start.on = true; addEventListener('online', run); document.addEventListener('visibilitychange', run); addEventListener('pagehide', run); addEventListener('pageshow', e => e.persisted && run()); }
  }
  return { start, run, get state() { return state; } };
})();
