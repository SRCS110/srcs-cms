/*! SRCS CMS inline editor · Sync Race Studios */
(() => {
  if (window.__srcsCms) return;
  window.__srcsCms = true;

  const me = document.currentScript;
  const SITE = me.getAttribute('data-site');
  const API = me.getAttribute('data-api');
  const START = me.getAttribute('data-mode') || 'idle';
  // Demo mode: no sign-in, nothing leaves the browser. Used on public demo sites.
  const DEMO = me.getAttribute('data-demo') === '1';
  const KEY = 'srcs-cms:' + SITE;
  const DRAFT_KEY = `srcs-cms:draft:${SITE}:${location.pathname}`;
  const DRAFT_DAYS = 14;
  const MAX_W = 2400;
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = MAC ? '⌘' : 'Ctrl';
  const PLAIN = (() => { const d = document.createElement('div'); d.contentEditable = 'plaintext-only'; return d.contentEditable === 'plaintext-only'; })();
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------- helpers
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const b64e = (obj) => { const b = new TextEncoder().encode(JSON.stringify(obj)); let s = ''; b.forEach((c) => { s += String.fromCharCode(c); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const b64d = (str) => { const s = atob(str.replace(/-/g, '+').replace(/_/g, '/')); return JSON.parse(new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)))); };
  const fmtDate = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const ago = (t) => {
    const s = Math.round((Date.now() - new Date(t).getTime()) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return fmtDate(t);
  };
  const dayLabel = (iso) => {
    const d = new Date(iso), t = new Date();
    const k = (x) => x.toDateString();
    if (k(d) === k(t)) return 'Today';
    t.setDate(t.getDate() - 1);
    if (k(d) === k(t)) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  };
  // append() would print null/false and arrays as text, so they are filtered and flattened here.
  const add = (el, ...kids) => { el.append(...kids.flat(9).filter((k) => k != null && k !== false)); return el; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const pretty = (k) => cap(String(k).replace(/[-_]+/g, ' ').trim());
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  // ---------------------------------------------------------------- auth
  const auth = {
    // Only site passes (scms1.…) are used here; anything older is cleared and means "sign in".
    get() { if (DEMO) return { access_token: 'demo' }; try { const raw = store.get(KEY); const a = raw ? b64d(raw) : null; if (a && !String(a.access_token || '').startsWith('scms1.')) { store.del(KEY); return null; } return a; } catch { return null; } },
    set(a) { store.set(KEY, b64e(a)); },
    clear() { store.del(KEY); },
  };

  function loginUrl() {
    const ret = new URL(location.href);
    ret.hash = '';
    ret.searchParams.set('edit', '');
    return `${API}/login.html?site=${encodeURIComponent(SITE)}&return=${encodeURIComponent(ret.href)}`;
  }

  // Site passes can't be renewed from here; the sign-in page issues a new one.
  async function refresh() { throw Object.assign(new Error('Please sign in'), { status: 401 }); }
  // Less than 2 hours left: renew before editing starts, so no work is lost to an expiry.
  const renewSoon = () => { const a = auth.get(); return !DEMO && (!a || (a.expires_at && a.expires_at * 1000 - Date.now() < 2 * 3600_000)); };

  async function api(method, path, body, retry = true) {
    if (DEMO) return demoApi(method, path, body);
    let a = auth.get();
    if (!a) throw Object.assign(new Error('Please sign in'), { status: 401 });
    if (a.expires_at && a.expires_at * 1000 - Date.now() < 30_000) a = await refresh();
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: { Authorization: 'Bearer ' + a.access_token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw Object.assign(new Error('Can’t reach the editor service. Check your connection and try again.'), { status: 0 });
    }
    if (res.status === 401 && retry) { await refresh(); return api(method, path, body, false); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
    return data;
  }

  // ---------------------------------------------------------------- region model
  const regionId = (r) => (r.global ? 'g:' : 'k:') + r.key;
  const typeOf = (el) => {
    const t = el.getAttribute('data-cms-type');
    if (t && ['text', 'rich', 'link', 'image', 'list'].includes(t)) return t;
    return el.tagName === 'IMG' ? 'image' : 'text';
  };
  // Browsers switch editable elements to pre-wrap, so this is read once, before editing starts.
  const isMultiline = (el) => {
    const v = el.getAttribute('data-srcs-ml');
    if (v != null) return v === '1';
    const ml = /^pre/.test(getComputedStyle(el).whiteSpace);
    el.setAttribute('data-srcs-ml', ml ? '1' : '0');
    return ml;
  };
  const INLINE_HOST = /^(P|H[1-6]|SPAN|A|BUTTON|LABEL|STRONG|EM|B|I|SMALL|FIGCAPTION|TD|TH|DT|DD|CITE|Q|SUMMARY|LEGEND|CAPTION)$/;

  function valueOf(el, type) {
    switch (type) {
      // Single-line text renders with collapsed whitespace, so save it that way.
      case 'text': return isMultiline(el) ? el.innerText.replace(/\r/g, '') : el.textContent.replace(/\s+/g, ' ').trim();
      case 'rich': return el.innerHTML;
      case 'link': return { text: el.textContent.replace(/\s+/g, ' ').trim(), href: el.getAttribute('href') || '' };
      case 'image': return { src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '', width: el.getAttribute('width') || undefined, height: el.getAttribute('height') || undefined };
      default: return null;
    }
  }

  function fieldsOf(item) {
    const out = {};
    for (const f of item.querySelectorAll('[data-cms-field]')) out[f.getAttribute('data-cms-field')] = { type: typeOf(f), value: valueOf(f, typeOf(f)) };
    return out;
  }

  function listValue(region) {
    return [...region.el.children].map((ch) => {
      const src = Number(ch.getAttribute('data-cms-src'));
      const now = fieldsOf(ch);
      const base = region.templates[src] || {};
      const fields = {};
      for (const [k, v] of Object.entries(now)) if (JSON.stringify(v.value) !== JSON.stringify(base[k]?.value)) fields[k] = v;
      return Object.keys(fields).length ? { src, fields } : { src };
    });
  }

  function snapshot(region) {
    if (region.type === 'list') {
      [...region.el.children].forEach((ch, i) => ch.setAttribute('data-cms-src', String(i)));
      region.templates = [...region.el.children].map(fieldsOf);
      region.orig = JSON.stringify(listValue(region));
    } else {
      region.orig = JSON.stringify(valueOf(region.el, region.type));
    }
  }

  const current = (region) => JSON.stringify(region.type === 'list' ? listValue(region) : valueOf(region.el, region.type));
  const isDirty = (region) => current(region) !== region.orig;

  function scan(allowed) {
    const seenGlobal = new Map();
    S.regions = [];
    for (const el of document.querySelectorAll('[data-cms],[data-cms-global]')) {
      if (el.parentElement && el.parentElement.closest('[data-cms-type="list"]')) continue;
      if (el.closest('[data-srcs-ui]')) continue;
      const key = el.getAttribute('data-cms') || el.getAttribute('data-cms-global');
      const global = !el.hasAttribute('data-cms');
      if (allowed && !allowed.has((global ? 'g:' : 'k:') + key)) continue;
      if (global && seenGlobal.has(key)) { seenGlobal.get(key).mirrors.push(el); continue; }
      const region = { el, key, global, type: typeOf(el), max: Number(el.getAttribute('data-cms-max')) || 0, mirrors: [] };
      if (region.type === 'list') el.querySelectorAll('[data-cms-field]').forEach(isMultiline);
      region.multiline = region.type === 'text' && isMultiline(el);
      snapshot(region);
      if (global) seenGlobal.set(key, region);
      S.regions.push(region);
    }
    S.sections = sectionsOf(S.regions);
  }

  const regionFor = (el) => S.regions.find((r) => r.el === el || r.mirrors.includes(el));

  // Friendly names. Keys like "text-3" or "kicker-1" mean nothing to a client, so the
  // editor names areas by what they are and shows their words.
  const KIND = {
    kicker: 'Small label', eyebrow: 'Small label', label: 'Label', title: 'Title', headline: 'Headline', heading: 'Heading',
    subhead: 'Subheading', subheading: 'Subheading', subtitle: 'Subtitle', lede: 'Intro text', intro: 'Intro text',
    text: 'Text', body: 'Text', copy: 'Text', para: 'Text', paragraph: 'Text', note: 'Small print', tag: 'Tag',
    button: 'Button', btn: 'Button', cta: 'Button', image: 'Image', img: 'Image', photo: 'Image', logo: 'Logo',
    link: 'Link', phone: 'Phone number', email: 'Email address', address: 'Address', hours: 'Opening hours',
    quote: 'Quote', price: 'Price', name: 'Name', list: 'List', menu: 'Menu', caption: 'Caption',
  };
  function describe(r) {
    const custom = r.el.getAttribute('data-cms-label');
    if (custom) return cap(custom);
    const k = r.key.toLowerCase();
    const m = k.match(/^([a-z]+)(?:[-_]?\d+)?$/);
    if (m && KIND[m[1]]) return KIND[m[1]];
    return pretty(k);
  }
  const fieldName = (f) => KIND[f.toLowerCase()] || pretty(f);
  function previewOf(el, type) {
    if (type === 'image') return el.getAttribute('alt') || 'Image without a description';
    if (type === 'list') return plural(el.children.length, 'item');
    return clip(el.textContent, 90) || 'Empty';
  }
  const TYPE_NAME = { text: 'Text', rich: 'Formatted text', link: 'Button / link', image: 'Image', list: 'List', item: 'List item' };
  const TYPE_HINT = {
    text: 'Type directly on the page.',
    rich: `Type on the page. Select words to make them bold, italic or a link (${MOD}+B, ${MOD}+I, ${MOD}+K).`,
    link: 'Edit the words on the page. Set where it goes in the box beside it.',
    image: 'Click Replace, or drag a photo from your computer onto the image.',
    item: 'Move, duplicate or delete this item with the box beside it.',
  };

  // Groups areas by the page section they sit in, so long pages are easy to scan.
  function sectionsOf(regions) {
    const out = [];
    for (const r of regions) {
      const node = r.el.closest('[data-cms-section],section,header,footer,article,aside,nav') || null;
      const last = out[out.length - 1];
      if (last && last.node === node) { last.regions.push(r); continue; }
      out.push({ node, name: sectionName(node), regions: [r] });
    }
    return out;
  }
  function sectionName(sec) {
    if (!sec) return 'Page';
    const n = sec.getAttribute('data-cms-section') || sec.getAttribute('aria-label');
    if (n) return clip(n, 34);
    const hd = sec.querySelector('h1,h2,h3');
    if (hd && hd.textContent.trim()) return clip(hd.textContent, 34);
    if (sec.id) return pretty(sec.id);
    return { HEADER: 'Header', FOOTER: 'Footer', NAV: 'Menu', ASIDE: 'Sidebar' }[sec.tagName] || 'Section';
  }

  function editableTargets() {
    const out = [];
    for (const r of S.regions) {
      if (r.type === 'list') {
        r.el.setAttribute('data-srcs-kind', 'list');
        for (const f of r.el.querySelectorAll('[data-cms-field]')) out.push([f, typeOf(f), r]);
      } else {
        out.push([r.el, r.type, r]);
        for (const m of r.mirrors) out.push([m, r.type, r]);
      }
    }
    return out;
  }

  function setEditable(on) {
    for (const [el, type] of editableTargets()) {
      if (on) {
        if (el.getAttribute('data-srcs-ed') !== 'sel') el.setAttribute('data-srcs-ed', '');
        if (type === 'text' || type === 'link') { el.contentEditable = PLAIN ? 'plaintext-only' : 'true'; blockCount.set(el, blocks(el)); }
        else if (type === 'rich') el.contentEditable = 'true';
        if (type === 'image') { el.setAttribute('tabindex', '0'); el.setAttribute('role', 'button'); el.setAttribute('aria-label', 'Edit image'); }
        el.spellcheck = true;
      } else {
        el.removeAttribute('data-srcs-ed');
        el.removeAttribute('data-srcs-dirty');
        if (el.isContentEditable || el.hasAttribute('contenteditable')) el.removeAttribute('contenteditable');
        if (type === 'image') { el.removeAttribute('tabindex'); el.removeAttribute('role'); el.removeAttribute('aria-label'); }
      }
    }
    for (const r of S.regions) if (r.type === 'list' && !on) r.el.removeAttribute('data-srcs-kind');
    document.documentElement.classList.toggle('srcs-on', on);
  }

  // ---------------------------------------------------------------- page snapshots
  // One shape for undo/redo, drafts, discard and the demo backend: per area, its HTML and image/link attributes.
  const ATTRS = ['src', 'alt', 'href', 'width', 'height'];
  // Editor-only markers inside lists are left out, so selecting something is never an "edit".
  const clean = (html) => html.replace(/ (?:data-srcs-(?:ed|flash|drop|dirty)|contenteditable|spellcheck)(?:="[^"]*")?/g, '');
  function capture(regions = S.regions) {
    const m = {};
    for (const r of regions) {
      const e = { attrs: {} };
      if (r.type !== 'image') e.html = clean(r.el.innerHTML);
      for (const a of ATTRS) { const v = r.el.getAttribute(a); if (v != null) e.attrs[a] = v; }
      m[regionId(r)] = e;
    }
    return m;
  }
  function restore(m, { ids } = {}) {
    const changed = [];
    for (const r of S.regions) {
      const id = regionId(r);
      const st = m[id];
      if (!st || (ids && !ids.includes(id))) continue;
      for (const el of [r.el, ...r.mirrors]) {
        if (r.type !== 'image' && st.html != null && el.innerHTML !== st.html) el.innerHTML = st.html;
        if (r.type === 'image' || r.type === 'link') {
          for (const a of ATTRS) {
            if (r.type === 'link' && a !== 'href') continue;
            const v = st.attrs[a];
            if (v == null) el.removeAttribute(a); else if (el.getAttribute(a) !== v) el.setAttribute(a, v);
          }
          if (r.type === 'image' && el.getAttribute('srcset') && st.attrs.src) el.removeAttribute('srcset');
        }
      }
      changed.push(r);
    }
    if (S.mode === 'edit') setEditable(true);
    document.querySelectorAll('[data-srcs-ed="sel"]').forEach((e) => e.setAttribute('data-srcs-ed', ''));
    return changed;
  }
  const diffIds = (a, b) => Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

  // ---------------------------------------------------------------- undo / redo
  const H = { undo: [], redo: [], cur: null, curJson: '', lastKey: null, lastAt: 0 };
  function histReset() { H.undo = []; H.redo = []; H.cur = capture(); H.curJson = JSON.stringify(H.cur); H.lastKey = null; }
  // Called after every change. Typing in one area within a moment counts as one step.
  function record(key) {
    if (!H.cur) return;
    const next = capture();
    const js = JSON.stringify(next);
    if (js === H.curJson) return;
    const now = Date.now();
    if (!(key && key === H.lastKey && now - H.lastAt < 1500)) {
      H.undo.push(H.cur);
      if (H.undo.length > 200) H.undo.shift();
    }
    H.cur = next; H.curJson = js; H.redo = []; H.lastKey = key || null; H.lastAt = now;
    scheduleDraft();
  }
  function stepHistory(dir) {
    const from = dir < 0 ? H.undo : H.redo, to = dir < 0 ? H.redo : H.undo;
    if (!from.length) { toast(dir < 0 ? 'Nothing to undo.' : 'Nothing to redo.'); return; }
    to.push(H.cur);
    const prev = H.cur;
    H.cur = from.pop(); H.curJson = JSON.stringify(H.cur); H.lastKey = null;
    hidePop();
    const ids = diffIds(prev, H.cur);
    restore(H.cur, { ids });
    S.sel = null;
    const r = S.regions.find((x) => regionId(x) === ids[0]);
    if (r) { reveal(r.el); flash(r.el); }
    scheduleDraft();
    renderBar(true);
  }
  const undo = () => stepHistory(-1);
  const redo = () => stepHistory(1);

  // ---------------------------------------------------------------- drafts
  // Unpublished edits are kept on this device, so a reload, a dead battery or an expired
  // sign-in never loses work.
  let draftTimer;
  function scheduleDraft() { if (DEMO) return; clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 600); }
  function saveDraft() {
    if (DEMO || !S.session) return;
    const dirty = S.regions.filter(isDirty);
    if (!dirty.length) { clearDraft(); return; }
    const ok = store.set(DRAFT_KEY, JSON.stringify({ v: 1, sha: S.session.sha, at: Date.now(), regions: capture(dirty) }));
    S.draftAt = ok ? Date.now() : null;
    renderBar();
  }
  function clearDraft() { clearTimeout(draftTimer); store.del(DRAFT_KEY); S.draftAt = null; }
  function readDraft() {
    try {
      const d = JSON.parse(store.get(DRAFT_KEY) || 'null');
      if (!d || d.v !== 1 || !d.regions || Date.now() - d.at > DRAFT_DAYS * 864e5) { clearDraft(); return null; }
      return d;
    } catch { clearDraft(); return null; }
  }
  async function offerDraft() {
    const d = readDraft();
    if (!d) return;
    const same = d.sha === S.session.sha;
    // Lists are stored by position, so they only come back onto the exact version they were made on.
    const ids = S.regions.filter((r) => d.regions[regionId(r)] && (same || r.type !== 'list')).map(regionId);
    if (!ids.length) { clearDraft(); return; }
    const ok = await dialog({
      title: 'Pick up where you left off?',
      body: `You have ${plural(ids.length, 'unpublished change')} on this page from ${ago(d.at)}.` + (same ? '' : ' The page has been published since then, so check them before publishing.'),
      ok: 'Restore changes', cancel: 'Start fresh',
    });
    if (!ok) { clearDraft(); return; }
    restore(d.regions, { ids });
    record();
    toast(`Restored ${plural(ids.length, 'change')}.`);
    renderBar(true);
  }

  // ---------------------------------------------------------------- demo backend (in memory)
  const demo = { n: 0, edits: [], published: null, polls: {}, members: [{ user_id: 'you', email: 'you@yourbusiness.com', role: 'owner', created_at: new Date().toISOString() }] };
  const fakeSha = () => Array.from({ length: 40 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
  async function demoApi(method, path, body) {
    await sleep(300);
    const p = path.split('?')[0];
    const who = 'you@yourbusiness.com';
    if (p === '/api/session') return { site: { key: SITE, name: document.title, mode: 'html' }, user: { email: who, role: 'owner' }, file: 'index.html', sha: 'demo', regions: null };
    if (p === '/api/publish') {
      const commit = fakeSha();
      demo.edits.unshift({ id: ++demo.n, kind: 'edit', editor_email: who, page_path: location.pathname, regions: body.changes.map((c) => c.key), files: ['index.html'], commit_sha: commit, created_at: new Date().toISOString(), before: demo.published, ids: body.changes.map((c) => (c.global ? 'g:' : 'k:') + c.key) });
      demo.published = capture();
      return { commit, sha: 'demo', files: ['index.html'] };
    }
    if (p === '/api/status') { const c = new URLSearchParams(path.split('?')[1]).get('commit'); demo.polls[c] = (demo.polls[c] || 0) + 1; return { state: demo.polls[c] >= 2 ? 'live' : 'building' }; }
    if (p === '/api/history') return { edits: demo.edits.map(({ before, ids, ...e }) => e) };
    if (p === '/api/revert') {
      const e = demo.edits.find((x) => x.id === body.editId);
      if (!e?.before) return { commit: null, message: 'Nothing to restore.' };
      restore(e.before, { ids: e.ids });
      demo.published = capture();
      const commit = fakeSha();
      demo.edits.unshift({ id: ++demo.n, kind: 'revert', editor_email: who, page_path: e.page_path, regions: e.regions, files: e.files, commit_sha: commit, created_at: new Date().toISOString(), before: null, ids: [] });
      return { commit, files: e.files };
    }
    if (p === '/api/members') {
      if (method === 'POST') { demo.members.push({ user_id: 'u' + demo.members.length, email: String(body.email).toLowerCase(), role: body.role === 'owner' ? 'owner' : 'editor', created_at: new Date().toISOString() }); return { ok: true, invited: true }; }
      if (method === 'PATCH') return { ok: true, sent: 'link' };
      if (method === 'DELETE') { demo.members = demo.members.filter((m) => m.user_id !== body.userId); return { ok: true }; }
      return { members: demo.members, you: 'you' };
    }
    throw Object.assign(new Error('Not available in the demo'), { status: 400 });
  }

  // ---------------------------------------------------------------- page styles
  const pageCss = `
    html.srcs-on [data-srcs-ed]{outline:1px dashed rgba(196,98,58,.55)!important;outline-offset:3px!important;cursor:text!important;transition:outline-color .15s,outline-offset .15s}
    html.srcs-on [data-srcs-ed]:hover{outline:1.5px solid rgba(196,98,58,.9)!important}
    html.srcs-on [data-srcs-ed][data-srcs-dirty]{outline:1.5px solid #A24C29!important}
    html.srcs-on [data-srcs-ed="sel"]{outline:2px solid #C4623A!important;outline-offset:4px!important;box-shadow:0 0 0 6px rgba(196,98,58,.12)!important}
    html.srcs-on img[data-srcs-ed],html.srcs-on [data-srcs-kind="list"]>*{cursor:pointer!important}
    html.srcs-on [data-srcs-kind="list"]>*{outline:1px dotted rgba(196,98,58,.35);outline-offset:2px}
    html.srcs-on [data-srcs-kind="list"][data-srcs-dirty]{outline:1.5px solid #A24C29;outline-offset:6px}
    html.srcs-on [data-srcs-ed]:focus{outline:2px solid #C4623A!important}
    html.srcs-on [data-srcs-ed]:not(img):empty{min-width:3ch;min-height:1em;display:inline-block}
    html.srcs-on [data-srcs-ed]:not(img):empty::before{content:"Type here";opacity:.4;font-style:italic}
    html.srcs-on [data-srcs-drop]{outline:3px dashed #C4623A!important;outline-offset:-3px!important;opacity:.75}
    html.srcs-on [data-srcs-flash]{animation:srcs-flash 1.1s ease-out}
    @keyframes srcs-flash{0%{box-shadow:0 0 0 0 rgba(196,98,58,.55)}100%{box-shadow:0 0 0 14px rgba(196,98,58,0)}}
    html.srcs-on{scroll-padding:80px 0 40px}
    @media (min-width:761px){html.srcs-side{padding-left:var(--srcs-side,288px)!important}}
  `;

  const uiCss = `
    :host{all:initial}
    *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
    button,input,select,textarea{font:inherit}
    :focus-visible{outline:2px solid #C4623A;outline-offset:2px}
    .layer{position:fixed;inset:0;pointer-events:none;z-index:2147483646;color:#1E1B18;font-size:13px;line-height:1.4}

    /* side panel */
    .side{pointer-events:auto;position:fixed;top:0;left:0;bottom:0;width:288px;background:#FFFDFA;color:#1E1B18;display:flex;flex-direction:column;border-right:1px solid #ECE4D9;box-shadow:6px 0 28px rgba(30,27,24,.07);transition:width .18s ease,transform .22s ease;overflow:hidden auto;scrollbar-width:thin}
    .side.mini{width:60px}
    .side.mini .full,.side.mini .lbl,.side.mini .mark{display:none!important}
    .mini-only{display:none!important}
    .side.mini .mini-only{display:flex!important}
    .shead{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 10px 10px 16px;min-height:58px;flex:none}
    .side.mini .shead{padding:12px 0;justify-content:center}
    .mark{display:flex;align-items:center;gap:10px;min-width:0}
    .mark .lg{width:30px;height:30px;border-radius:9px;background:#1E1B18;display:flex;align-items:center;justify-content:center;flex:none}
    .mark b{display:block;font-size:13px;font-weight:650;letter-spacing:.01em}
    .mark small{display:block;font-size:11.5px;color:#8A8177;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:170px}
    .ib{border:0;background:none;color:#6B635A;width:34px;height:34px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none}
    .ib:hover{color:#1E1B18;background:#F3EDE5}
    .ib[disabled]{opacity:.35;cursor:default;background:none}
    .tools{display:flex;align-items:center;gap:4px;padding:0 12px 12px;flex:none}
    .side.mini .tools{flex-direction:column;padding:0 0 8px}
    .seg{display:grid;grid-template-columns:1fr 1fr;background:#F3EDE5;padding:3px;border-radius:10px;flex:1}
    .seg button{display:flex;align-items:center;justify-content:center;gap:6px;background:transparent;color:#6B635A;border:0;padding:6px 10px;font-size:13px;cursor:pointer;min-height:32px;border-radius:7px}
    .seg button[aria-pressed="true"]{background:#fff;color:#1E1B18;box-shadow:0 1px 3px rgba(30,27,24,.12);font-weight:550}
    .side.mini .seg{grid-template-columns:1fr;gap:2px;background:none;padding:0;flex:none}
    .side.mini .seg button{min-height:38px;width:40px}
    .side.mini .seg button[aria-pressed="true"]{background:#F3EDE5;box-shadow:none}
    .card{margin:0 12px 12px;padding:14px;background:#fff;border:1px solid #ECE4D9;border-radius:12px;display:flex;flex-direction:column;gap:10px;flex:none}
    .row2{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px}
    .count{font-weight:600;font-size:14px}
    .saved{font-size:11.5px;color:#8A8177;display:flex;align-items:center;gap:5px}
    .saved i{width:6px;height:6px;border-radius:50%;background:#5DBB86;display:inline-block}
    .sec{padding:12px 16px;display:flex;flex-direction:column;gap:8px;flex:none;border-top:1px solid #F0E9E0}
    .sec h3{margin:0;font-size:10.5px;letter-spacing:.12em;font-weight:650;color:#9A9086;display:flex;justify-content:space-between;text-transform:uppercase}
    .sec.grow{flex:1;min-height:240px;padding-bottom:0}
    .sel-name{font-size:14px;font-weight:600;line-height:1.3;word-break:break-word}
    .sel-prev{font-size:12.5px;color:#5E574F;line-height:1.45;border-left:2px solid #ECE4D9;padding-left:8px;word-break:break-word}
    .muted{color:#8A8177;font-size:12px;line-height:1.5}
    .over{color:#B3261E;font-weight:600}
    .tags{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
    .tag{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#5E574F;background:#F3EDE5;padding:3px 8px;border-radius:20px}
    .tag.hot{background:#FBE9E1;color:#A24C29}
    .meter{height:4px;background:#F0E9E0;border-radius:4px;overflow:hidden}
    .meter i{display:block;height:100%;background:#C4623A;border-radius:4px;transition:width .15s}
    .meter.over i{background:#B3261E}
    .find{width:100%;background:#fff;border:1px solid #E5DCD0;color:#1E1B18;padding:8px 10px 8px 32px;font-size:13px;border-radius:9px}
    .find:focus{outline:none;border-color:#C4623A;box-shadow:0 0 0 3px rgba(196,98,58,.15)}
    .findw{position:relative}
    .findw svg{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:#9A9086}
    .list{flex:1;overflow:auto;min-height:60px;margin:0 -8px;padding:0 0 12px;scrollbar-width:thin}
    .grp{font-size:11px;font-weight:600;color:#9A9086;padding:10px 8px 4px;position:sticky;top:0;background:#FFFDFA;z-index:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .list button{display:flex;width:100%;align-items:center;gap:9px;background:none;border:0;color:#3C3631;padding:6px 8px;cursor:pointer;text-align:left;font-size:13px;min-height:34px;border-radius:8px}
    .list button:hover{background:#F6F1EA}
    .list button[aria-current="true"]{background:#FBE9E1;color:#1E1B18}
    .list .ti{color:#A89E93;flex:none;display:flex}
    .list button[aria-current="true"] .ti{color:#C4623A}
    .list .nm{flex:1;min-width:0;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dot{width:7px;height:7px;border-radius:50%;background:#C4623A;flex:none}
    .fill{flex:1}
    .nav{display:flex;flex-direction:column;padding:6px 8px;flex:none}
    .nav.top{border-top:1px solid #F0E9E0}
    .nav button{display:flex;align-items:center;gap:10px;background:none;border:0;color:#3C3631;padding:7px 10px;font-size:13px;cursor:pointer;min-height:36px;text-align:left;position:relative;border-radius:8px}
    .nav button:hover,.nav button[aria-pressed="true"]{background:#F3EDE5;color:#1E1B18}
    .nav button[disabled]{opacity:.4;cursor:default;background:none}
    .nav button svg{color:#6B635A;flex:none}
    .side.mini .nav button{justify-content:center;padding:8px 0}
    .nav button.pubi{color:#fff;background:#C4623A;margin-bottom:4px}
    .nav button.pubi svg{color:#fff}
    .nav button.pubi:hover{background:#A24C29}
    .nav button.pubi[disabled]{background:#F3EDE5;color:#6B635A}
    .nav button.pubi[disabled] svg{color:#6B635A}
    .nav .kb{margin-left:auto;font-size:11px;color:#A89E93}
    .badge{position:absolute;top:1px;right:3px;background:#1E1B18;color:#fff;font-size:10px;min-width:16px;height:16px;border-radius:8px;padding:0 4px;display:flex;align-items:center;justify-content:center;font-weight:700}
    .sfoot{border-top:1px solid #F0E9E0}
    .sfab{pointer-events:auto;position:fixed;left:12px;bottom:12px;background:#1E1B18;color:#fff;border:0;padding:11px 16px;font-size:14px;cursor:pointer;box-shadow:0 10px 28px rgba(30,27,24,.28);display:none;gap:8px;align-items:center;min-height:46px;border-radius:24px}
    .sfab b{background:#C4623A;color:#fff;font-size:11px;padding:2px 7px;border-radius:9px}

    /* buttons */
    .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid #E0D7CB;background:#fff;color:#1E1B18;padding:8px 12px;font-size:13px;cursor:pointer;min-height:36px;border-radius:9px;text-decoration:none}
    .btn:hover{border-color:#C9BDAE;background:#FBF8F4}
    .btn.ghost{border-color:transparent;background:none;color:#6B635A}
    .btn.ghost:hover{background:#F3EDE5;color:#1E1B18}
    .btn.primary,.go{background:#C4623A;border-color:#C4623A;color:#fff;font-weight:600}
    .btn.primary:hover,.go:hover{background:#A24C29;border-color:#A24C29}
    .btn.block{width:100%;min-height:42px}
    .btn.sm{padding:5px 9px;min-height:30px;font-size:12px}
    .btn[disabled],.go[disabled]{opacity:.45;cursor:default;pointer-events:none}
    .danger{color:#8C1D18!important}
    .btns{display:flex;gap:6px;flex-wrap:wrap}

    /* publish status */
    .pill{display:flex;align-items:center;gap:8px;padding:6px 10px;font-size:12.5px;border-radius:20px;font-weight:550}
    .pill i{width:8px;height:8px;border-radius:50%;display:inline-block}
    .pill.busy{background:#FBE9E1;color:#8A3E1F}.pill.busy i{background:#E08A63;animation:p 1s infinite alternate}
    .pill.live{background:#E3F3EA;color:#1F5C3C}.pill.live i{background:#3FA36B}
    .pill.fail{background:#FBE4E2;color:#8C1D18}.pill.fail i{background:#D9534F}
    .prog{height:3px;background:#F0E9E0;border-radius:3px;overflow:hidden;position:relative}
    .prog i{position:absolute;top:0;bottom:0;width:40%;background:#C4623A;border-radius:3px;animation:slide 1.3s ease-in-out infinite}
    @keyframes slide{0%{left:-40%}100%{left:100%}}
    @keyframes p{to{opacity:.3}}

    .fab{pointer-events:auto;position:fixed;right:18px;bottom:18px;background:#1E1B18;color:#fff;border:0;padding:12px 18px 12px 14px;font-size:14px;cursor:pointer;box-shadow:0 12px 30px rgba(30,27,24,.3);display:flex;gap:10px;align-items:center;min-height:46px;border-radius:24px}
    .fab:hover{background:#000}

    /* floating tools */
    .pop{pointer-events:auto;position:fixed;background:#fff;color:#1E1B18;border:1px solid #E5DCD0;border-radius:12px;box-shadow:0 16px 40px rgba(30,27,24,.16),0 2px 6px rgba(30,27,24,.06);padding:6px;font-size:13px;display:flex;gap:4px;align-items:center;flex-wrap:wrap;max-width:min(440px,calc(100vw - 16px));animation:in .12s ease-out}
    @keyframes in{from{opacity:0;transform:translateY(4px)}}
    .pop.form{flex-direction:column;align-items:stretch;gap:8px;padding:12px;width:min(340px,calc(100vw - 16px))}
    .pop .tb{border:0;background:#fff;color:#1E1B18;min-width:32px;height:32px;padding:0 8px;cursor:pointer;font-size:13px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;gap:5px}
    .pop .tb:hover{background:#F3EDE5}
    .pop .tb[aria-pressed="true"]{background:#FBE9E1;color:#A24C29}
    .pop .sepv{width:1px;align-self:stretch;background:#ECE4D9;margin:4px 2px}
    .pop .linkchip{display:flex;align-items:center;gap:6px;max-width:220px;padding:0 6px;color:#A24C29;font-size:12px}
    .pop .linkchip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .pop label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:#5E574F;font-weight:550}
    .pop input[type=text],.pop input[type=url],.pop input:not([type]){border:1px solid #E0D7CB;padding:8px 10px;font-size:14px;width:100%;color:#1E1B18;background:#fff;border-radius:8px}
    .pop input:focus{outline:none;border-color:#C4623A;box-shadow:0 0 0 3px rgba(196,98,58,.15)}
    .pop .row{display:flex;gap:6px;width:100%;align-items:center}
    .pop .thumb{width:100%;max-height:150px;object-fit:contain;background:#F6F1EA;border-radius:8px}
    .pop .drop{border:1.5px dashed #E0D7CB;border-radius:9px;padding:10px;text-align:center;color:#8A8177;font-size:12px}
    .pop .drop.on{border-color:#C4623A;background:#FBE9E1;color:#A24C29}
    .pop .note{font-size:12px;color:#6B635A;width:100%;line-height:1.45}
    .pop .err{font-size:12px;color:#B3261E;width:100%;line-height:1.45}
    .pop .ctr{font-size:12px;color:#6B635A;padding:0 6px}
    .hover-tag{position:fixed;pointer-events:none;background:#C4623A;color:#fff;font-size:11px;font-weight:600;padding:3px 7px;border-radius:5px 5px 5px 0;white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(30,27,24,.2)}
    .hover-tag span{opacity:.8;font-weight:400}
    .chip{position:fixed;pointer-events:none;background:#1E1B18;color:#fff;font-size:11px;padding:3px 7px;border-radius:5px;font-variant-numeric:tabular-nums}
    .chip.over{background:#B3261E}

    /* side sheets */
    .panel{pointer-events:auto;position:fixed;top:0;right:0;bottom:0;width:min(400px,100vw);background:#FFFDFA;color:#1E1B18;border-left:1px solid #ECE4D9;box-shadow:-12px 0 40px rgba(30,27,24,.12);display:flex;flex-direction:column;animation:sl .18s ease-out}
    @keyframes sl{from{transform:translateX(24px);opacity:0}}
    .panel header{display:flex;justify-content:space-between;align-items:center;padding:14px 12px 14px 20px;border-bottom:1px solid #F0E9E0}
    .panel h2{margin:0;font-size:15px;font-weight:650}
    .panel .body{overflow:auto;flex:1}
    .item{padding:14px 20px;border-bottom:1px solid #F3EDE5;display:flex;flex-direction:column;gap:6px;font-size:13px}
    .item .meta{display:flex;justify-content:space-between;gap:8px;color:#8A8177;font-size:12px}
    .item .what{color:#1E1B18;font-size:13.5px;line-height:1.45}
    .item .acts{display:flex;justify-content:flex-end;gap:6px}
    .item a{color:#A24C29}
    .day{font-size:11px;font-weight:650;letter-spacing:.1em;text-transform:uppercase;color:#9A9086;padding:16px 20px 4px}
    .filters{display:flex;gap:6px;padding:12px 20px;border-bottom:1px solid #F0E9E0}
    .filters button{border:1px solid #E0D7CB;background:#fff;border-radius:20px;padding:5px 12px;font-size:12px;cursor:pointer;color:#5E574F}
    .filters button[aria-pressed="true"]{background:#1E1B18;color:#fff;border-color:#1E1B18}
    .panel form{padding:16px 20px;display:flex;flex-direction:column;gap:12px;border-bottom:1px solid #F0E9E0}
    .panel form input,.panel form select,.panel form textarea{border:1px solid #E0D7CB;padding:9px 10px;font-size:14px;width:100%;background:#fff;color:#1E1B18;border-radius:8px}
    .panel form input:focus,.panel form select:focus,.panel form textarea:focus{outline:none;border-color:#C4623A;box-shadow:0 0 0 3px rgba(196,98,58,.15)}
    .panel form textarea{resize:vertical;line-height:1.45}
    .panel form label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:#3C3631;font-weight:600}
    .panel form label small{font-weight:400;color:#8A8177}
    .panel form .check{flex-direction:row;align-items:center;gap:8px;font-weight:400;font-size:13px}
    .panel form .check input{width:auto}
    .panel form .two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .panel form fieldset{border:1px solid #ECE4D9;border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:8px;margin:0}
    .panel form legend{font-size:12px;font-weight:600;color:#3C3631;padding:0 4px}
    .panel .btn.go{min-height:40px}
    .empty{padding:28px 20px;color:#8A8177;font-size:13px;line-height:1.55}
    .tabs{display:flex;border-bottom:1px solid #F0E9E0;padding:0 12px}
    .tabs button{flex:1;border:0;background:none;padding:12px;font-size:13px;cursor:pointer;color:#8A8177;border-bottom:2px solid transparent;min-height:44px}
    .tabs button[aria-selected="true"]{color:#1E1B18;border-bottom-color:#C4623A;font-weight:600}
    .usage{font-size:12px;color:#6B635A;padding:12px 20px 0}

    /* toasts and dialogs */
    .toast{pointer-events:auto;position:fixed;bottom:20px;background:#1E1B18;color:#fff;padding:10px 10px 10px 16px;font-size:13.5px;box-shadow:0 12px 32px rgba(30,27,24,.25);max-width:min(460px,calc(100vw - 24px));border-radius:10px;display:flex;align-items:center;gap:12px;animation:in .15s ease-out}
    .toast.error{background:#8C1D18}
    .toast button{background:none;border:0;color:#F3A07A;font-weight:650;cursor:pointer;padding:6px 8px;border-radius:6px}
    .toast button:hover{background:rgba(255,255,255,.08)}
    .toast .msg{padding-right:6px}
    .scrim{pointer-events:auto;position:fixed;inset:0;background:rgba(30,27,24,.38);display:flex;align-items:center;justify-content:center;padding:16px;animation:fade .15s}
    @keyframes fade{from{opacity:0}}
    .dialog{background:#FFFDFA;color:#1E1B18;max-width:440px;width:100%;padding:24px;display:flex;flex-direction:column;gap:14px;box-shadow:0 24px 60px rgba(30,27,24,.25);border-radius:16px;max-height:calc(100vh - 32px);animation:pop .16s ease-out}
    @keyframes pop{from{opacity:0;transform:scale(.97)}}
    .dialog.wide{max-width:600px}
    .dialog h3{margin:0;font-size:18px;font-weight:650}
    .dialog p{margin:0;font-size:14px;line-height:1.55;color:#4A443E}
    .dialog .acts{display:flex;justify-content:flex-end;gap:8px;flex:none}
    .dialog .acts button{border:1px solid #E0D7CB;background:#fff;padding:10px 16px;font-size:13.5px;cursor:pointer;min-height:40px;color:#1E1B18;border-radius:9px}
    .dialog .acts button.go{background:#C4623A;border-color:#C4623A;color:#fff;font-weight:600}
    .dialog .acts button.go.red{background:#8C1D18;border-color:#8C1D18}
    .dialog .scroll{overflow:auto;margin:0 -24px;padding:0 24px;display:flex;flex-direction:column;gap:10px}
    .chg{border:1px solid #ECE4D9;border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;background:#fff}
    .chg .hd{display:flex;align-items:center;gap:8px}
    .chg .hd b{font-size:13.5px;flex:1;min-width:0}
    .chg .hd svg{color:#A89E93;flex:none}
    .diff{font-size:13px;line-height:1.55;color:#3C3631;word-break:break-word;white-space:pre-line}
    .diff del{background:#FBE4E2;color:#8C1D18;text-decoration:line-through;border-radius:3px;padding:0 1px}
    .diff ins{background:#E3F3EA;color:#1F5C3C;text-decoration:none;border-radius:3px;padding:0 1px}
    .ba{display:grid;grid-template-columns:1fr auto 1fr;gap:8px;align-items:center}
    .ba img{width:100%;height:90px;object-fit:cover;border-radius:8px;background:#F6F1EA}
    .issues{background:#FBE4E2;border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;color:#8C1D18;font-size:13px}
    .issues .is{display:flex;justify-content:space-between;align-items:center;gap:8px}
    .keys{display:grid;grid-template-columns:auto 1fr;gap:10px 16px;font-size:13.5px;align-items:center}
    kbd{font-family:inherit;font-size:12px;background:#F3EDE5;border:1px solid #E0D7CB;border-bottom-width:2px;border-radius:6px;padding:2px 7px;white-space:nowrap}
    .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
    @media (max-width:760px){.side,.side.mini{width:min(320px,90vw);transform:translateX(-104%)}.side.open{transform:none}.sfab{display:flex}}
    @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
  `;

  const logo = (size = 16) => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size)); svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('aria-hidden', 'true');
    const p1 = document.createElementNS(ns, 'path'); p1.setAttribute('d', 'M2 8h4V4h4v4h4'); p1.setAttribute('fill', 'none'); p1.setAttribute('stroke', '#E08A63'); p1.setAttribute('stroke-width', '1.6');
    const p2 = document.createElementNS(ns, 'path'); p2.setAttribute('d', 'M6 8v4h4'); p2.setAttribute('fill', 'none'); p2.setAttribute('stroke', '#FBF8F4'); p2.setAttribute('stroke-width', '1.6');
    svg.append(p1, p2);
    return svg;
  };

  const ICONS = {
    collapse: 'M15 6l-6 6 6 6', expand: 'M9 6l6 6-6 6', close: 'M6 6l12 12M18 6L6 18',
    edit: 'M4 20h4L19 9l-4-4L4 16v4z', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    publish: 'M12 16V4M7 9l5-5 5 5M5 20h14', history: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2',
    team: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 3.5a4 4 0 0 1 0 7.5M18 15c2.5.6 4 2.6 4 6',
    chat: 'M4 5h16v11H9l-5 4V5z', done: 'M5 12l5 5 9-10', out: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h11',
    menu: 'M4 7h16M4 12h16M4 17h16', reset: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4',
    undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3', redo: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3',
    text: 'M5 6h14M12 6v13', rich: 'M4 6h16M4 11h16M4 16h10', link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    unlink: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7M4 4l16 16',
    image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5a1 1 0 1 0 0-.1', list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.5M4.5 12h.5M4.5 18h.5',
    bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z', italic: 'M10 5h8M6 19h8M14 5l-4 14',
    clear: 'M6 5h12M12 5l-3 14M15 15l5 5M20 15l-5 5', ext: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6', copy: 'M8 8h12v12H8zM4 16V4h12', trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5', keys: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
    arrow: 'M5 12h14M13 6l6 6-6 6', check: 'M5 12l5 5 9-10', globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
  };
  const icon = (name, size = 18) => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, String(v));
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', ICONS[name]); svg.append(p);
    return svg;
  };

  // ---------------------------------------------------------------- state
  const S = {
    mode: 'off',          // off | idle | edit | preview
    session: null,
    regions: [],          // { el, key, global, type, orig, max, multiline, mirrors[] }
    sections: [],
    base: {},             // the page as last published (or as it was when editing started)
    sel: null,            // { el, region, field, type, item }
    status: 'idle',       // idle | saving | building | live | failed
    commit: null,
    panel: null,          // history | team | agent | null
    collapsed: store.get('srcs-cms:side') === '1',
    drawer: false,        // phones: tools panel open
    find: '',
    draftAt: null,
  };

  const narrow = () => matchMedia('(max-width:760px)').matches;
  const mini = () => !narrow() && (S.collapsed || S.mode === 'preview');
  const sideWidth = () => (narrow() ? 0 : mini() ? 60 : 288);
  function applyLayout(on) {
    const de = document.documentElement;
    de.classList.toggle('srcs-side', on);
    if (on) de.style.setProperty('--srcs-side', sideWidth() + 'px'); else de.style.removeProperty('--srcs-side');
  }
  addEventListener('resize', () => { if (S.mode === 'edit' || S.mode === 'preview') { applyLayout(true); renderBar(); } });

  // ---------------------------------------------------------------- UI shell
  const host = h('div', { 'data-srcs-ui': '' });
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.append(h('style', { text: uiCss }));
  const layer = h('div', { class: 'layer' });
  shadow.append(layer);
  const pageStyle = h('style', { 'data-srcs-ui': '', text: pageCss });

  const ui = {};
  function mountShell() {
    if (!host.isConnected) { document.documentElement.append(host); document.head.append(pageStyle); }
  }

  function toast(msg, kind, opts = {}) {
    ui.toast?.remove();
    clearTimeout(ui.toastT);
    const t = h('div', { class: 'toast' + (kind ? ' ' + kind : ''), role: kind === 'error' ? 'alert' : 'status' }, h('span', { class: 'msg' }, msg),
      opts.action ? h('button', { type: 'button', onclick: () => { t.remove(); opts.action.run(); } }, opts.action.label) : null);
    ui.toast = t;
    layer.append(t);
    const left = (ui.bar ? sideWidth() : 0);
    const right = ui.panel && !narrow() ? ui.panel.offsetWidth : 0;
    t.style.left = left + Math.max(12, (innerWidth - left - right - t.offsetWidth) / 2) + 'px';
    if (narrow() && ui.sfab) t.style.bottom = '72px';
    ui.toastT = setTimeout(() => t.remove(), opts.ms || (kind === 'error' ? 8000 : opts.action ? 6000 : 3500));
  }

  // Modal dialog with a focus trap. `build(close)` may return extra content.
  function dialog({ title, body, build, ok = 'OK', cancel = 'Cancel', danger, wide, okDisabled }) {
    return new Promise((resolve) => {
      const before = shadow.activeElement || document.activeElement;
      let done = false;
      const close = (v) => { if (done) return; done = true; scrim.remove(); resolve(v); try { before?.focus?.({ preventScroll: true }); } catch {} };
      const okBtn = ok ? h('button', { class: 'go' + (danger ? ' red' : ''), type: 'button', disabled: okDisabled || null, onclick: () => close(true) }, ok) : null;
      const box = h('div', { class: 'dialog' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h3', {}, title), body ? h('p', {}, body) : null, build ? build(close) : null,
        h('div', { class: 'acts' }, cancel ? h('button', { type: 'button', onclick: () => close(false) }, cancel) : null, okBtn));
      const scrim = h('div', { class: 'scrim', onclick: (e) => { if (e.target === scrim) close(false); } }, box);
      scrim.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(false); return; }
        if (e.key !== 'Tab') return;
        const f = [...box.querySelectorAll('button:not([disabled]),input,select,textarea,a[href]')];
        if (!f.length) return;
        const i = f.indexOf(shadow.activeElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      });
      layer.append(scrim);
      (okBtn && !okDisabled ? okBtn : box.querySelector('button')).focus();
    });
  }

  // Signed-in, not editing: a small button to start.
  function renderIdle() {
    clearUi();
    ui.fab = h('button', { class: 'fab', type: 'button', onclick: () => enterEdit() }, h('span', { style: 'display:flex;width:26px;height:26px;border-radius:8px;background:#333;align-items:center;justify-content:center' }, logo()), DEMO ? 'Try the editor' : 'Edit this page');
    layer.append(ui.fab);
  }

  function clearUi() {
    for (const k of ['fab', 'bar', 'sfab', 'pop', 'panel', 'hover', 'chip']) { ui[k]?.remove(); ui[k] = null; }
    S.panel = null;
  }

  // Re-rendering is batched to once per frame, however many changes arrive.
  let barRaf = 0;
  function renderBar(now) {
    if (now) { cancelAnimationFrame(barRaf); barRaf = 0; renderBarNow(); return; }
    if (barRaf) return;
    barRaf = requestAnimationFrame(() => { barRaf = 0; renderBarNow(); });
  }

  function renderBarNow() {
    if (S.mode !== 'edit' && S.mode !== 'preview') return;
    const dirty = S.regions.filter(isDirty);
    for (const r of S.regions) markDirty(r, dirty.includes(r));
    const n = dirty.length;
    const role = S.session?.user?.role;
    const status = S.status;
    const isMini = mini();
    const phone = narrow();

    // Keep scroll position and keyboard focus across re-renders.
    const oldList = ui.bar?.querySelector('.list');
    const keepScroll = oldList ? oldList.scrollTop : 0;
    const focusKey = shadow.activeElement?.getAttribute?.('data-k');

    const busy = status === 'saving' || status === 'building';
    const pill = status === 'saving' ? h('div', { class: 'pill busy', role: 'status' }, h('i'), 'Saving…')
      : status === 'building' ? h('div', { class: 'pill busy', role: 'status' }, h('i'), 'Publishing…')
      : status === 'live' ? h('div', { class: 'pill live', role: 'status' }, h('i'), 'Live')
      : status === 'failed' ? h('div', { class: 'pill fail', role: 'status' }, h('i'), 'Publish failed')
      : null;
    const countText = n === 0 ? 'No changes' : n === 1 ? '1 change' : `${n} changes`;
    const navBtn = (k, ic, label, onclick, attrs = {}) => h('button', { type: 'button', 'data-k': k, title: attrs.title || label, 'aria-label': attrs.badge ? `${label} (${attrs.badge})` : label, onclick, 'aria-pressed': attrs.pressed == null ? null : String(attrs.pressed), disabled: attrs.disabled || null, class: attrs.class || null },
      icon(ic), h('span', { class: 'lbl' }, label), attrs.kb ? h('span', { class: 'kb lbl' }, attrs.kb) : null, attrs.badge ? h('span', { class: 'badge mini-only', 'aria-hidden': 'true' }, String(attrs.badge)) : null);
    const ib = (k, ic, label, onclick, disabled) => h('button', { class: 'ib', type: 'button', 'data-k': k, title: label, 'aria-label': label, disabled: disabled || null, onclick }, icon(ic, 17));

    // Status card: what's changed, and publishing.
    const card = h('div', { class: 'card full' },
      h('div', { class: 'row2' }, h('span', { class: 'count' }, countText), pill || (S.draftAt && n ? h('span', { class: 'saved', title: 'Your changes are kept on this device until you publish' }, h('i'), 'Saved on this device') : null)),
      status === 'building' ? h('div', { class: 'prog', 'aria-hidden': 'true' }, h('i')) : null,
      status === 'building' ? h('div', { class: 'muted' }, 'Updating your live site. This usually takes about a minute; you can keep editing.') : null,
      status === 'live' ? h('a', { class: 'btn sm', href: liveUrl(), target: '_blank', rel: 'noopener', 'data-k': 'view' }, icon('ext', 14), 'View live page') : null,
      status === 'failed' ? h('div', { class: 'muted' }, 'Your edit is saved in History. Sync Race Studios has been notified.') : null,
      status !== 'saving' ? h('button', { class: 'btn primary block', type: 'button', 'data-k': 'pub', disabled: n ? null : true, onclick: openReview, title: `Review and publish (${MOD}+S)` }, icon('publish', 16), n ? `Review & publish` : 'Publish') : null,
      n && !busy ? h('button', { class: 'btn ghost sm', type: 'button', 'data-k': 'discard', onclick: discard, style: 'align-self:center' }, 'Discard all changes') : null);

    // Selected area
    let selBody;
    if (S.mode === 'preview') selBody = h('div', { class: 'muted' }, 'Previewing as a visitor. Switch back to Edit to keep making changes.');
    else if (S.sel) {
      const r = S.sel.region;
      const kind = S.sel.field ? S.sel.type : S.sel.type === 'item' ? 'item' : r.type;
      const len = r.max && r.type === 'text' ? (r.el.textContent || '').trim().length : 0;
      const name = S.sel.field ? `${describe(r)} › ${fieldName(S.sel.field)}` : S.sel.type === 'item' ? `${describe(r)} › item ${[...r.el.children].indexOf(S.sel.item) + 1}` : describe(r);
      selBody = h('div', { style: 'display:flex;flex-direction:column;gap:9px' },
        h('div', { class: 'sel-name' }, name),
        h('div', { class: 'tags' }, h('span', { class: 'tag' }, icon(kind === 'item' ? 'list' : kind === 'rich' ? 'rich' : kind, 12), TYPE_NAME[kind] || 'Text'), r.global ? h('span', { class: 'tag hot', title: 'Changing this updates it on every page' }, icon('globe', 12), 'Every page') : null),
        r.max ? h('div', { style: 'display:flex;flex-direction:column;gap:5px' },
          h('div', { class: 'row2', style: 'min-height:0' }, h('span', { class: 'muted' }, 'Length'), h('span', { class: 'muted' + (len > r.max ? ' over' : '') }, `${len}/${r.max} characters`)),
          h('div', { class: 'meter' + (len > r.max ? ' over' : '') }, h('i', { style: `width:${Math.min(100, (len / r.max) * 100)}%` }))) : null,
        h('div', { class: 'muted' }, TYPE_HINT[kind] || TYPE_HINT.text),
        isDirty(r) ? h('div', {}, h('button', { class: 'btn sm', type: 'button', 'data-k': 'reset', onclick: () => resetRegion(r) }, icon('reset', 14), 'Undo changes to this')) : null);
    } else selBody = h('div', { class: 'muted' }, S.regions.length ? 'Click any outlined area on the page, or pick one from the list below.' : 'Nothing on this page is editable.');

    // Page contents, grouped by section, named by their words.
    const list = h('div', { class: 'list', role: 'list', 'aria-label': 'Editable areas on this page' });
    const fillList = () => {
      const q = S.find.trim().toLowerCase();
      list.replaceChildren();
      const match = (r) => !q || describe(r).toLowerCase().includes(q) || previewOf(r.el, r.type).toLowerCase().includes(q) || r.key.includes(q);
      const grouped = S.sections.length > 1;
      let shown = 0;
      for (const sec of S.sections) {
        const rs = sec.regions.filter(match);
        if (!rs.length) continue;
        if (grouped) list.append(h('div', { class: 'grp', role: 'presentation' }, sec.name));
        for (const r of rs) {
          shown++;
          const words = previewOf(r.el, r.type);
          list.append(h('button', { type: 'button', role: 'listitem', 'data-k': 'r:' + regionId(r), 'aria-current': S.sel?.region === r ? 'true' : null, title: `${describe(r)}: ${words}`, onclick: () => jumpTo(r) },
            h('span', { class: 'ti' }, icon(r.type === 'rich' ? 'rich' : r.type, 15)),
            h('span', { class: 'nm' }, r.type === 'image' || r.type === 'list' ? `${describe(r)} · ${words}` : words),
            isDirty(r) ? h('span', { class: 'dot', title: 'Changed' }) : null));
        }
      }
      if (!shown) list.append(h('div', { class: 'muted', style: 'padding:8px' }, q ? 'No matches.' : 'Nothing to edit here.'));
    };
    fillList();
    const find = h('input', { class: 'find', type: 'search', 'data-k': 'find', placeholder: 'Find on this page', 'aria-label': 'Find an editable area', value: S.find });
    find.addEventListener('input', () => { S.find = find.value; fillList(); });

    const collapseBtn = phone
      ? h('button', { class: 'ib', type: 'button', 'data-k': 'col', 'aria-label': 'Close tools', title: 'Close', onclick: () => { S.drawer = false; renderBar(); } }, icon('close'))
      : h('button', { class: 'ib', type: 'button', 'data-k': 'col', 'aria-label': isMini ? 'Expand tools' : 'Collapse tools', 'aria-expanded': String(!isMini), title: (isMini ? 'Expand' : 'Collapse') + ` (${MOD}+\\)`, onclick: toggleSide }, icon(isMini ? 'expand' : 'collapse'));

    const siteName = S.session?.site?.name || location.hostname;
    const side = h('aside', { class: 'side bar' + (isMini ? ' mini' : '') + (phone && S.drawer ? ' open' : ''), 'aria-label': 'Site editor tools' },
      h('div', { class: 'shead' },
        h('div', { class: 'mark' }, h('span', { class: 'lg' }, logo()), h('span', { style: 'min-width:0' }, h('b', {}, DEMO ? 'Editor demo' : 'Editor'), h('small', { title: siteName }, `${clip(siteName, 30)} · ${location.pathname === '/' ? 'Home' : location.pathname}`))),
        collapseBtn),
      h('div', { class: 'tools' },
        h('div', { class: 'seg' },
          h('button', { type: 'button', 'data-k': 'm-edit', title: 'Edit', 'aria-pressed': String(S.mode === 'edit'), onclick: () => setMode('edit') }, isMini ? icon('edit') : null, h('span', { class: 'lbl' }, 'Edit')),
          h('button', { type: 'button', 'data-k': 'm-prev', title: 'Preview as a visitor', 'aria-pressed': String(S.mode === 'preview'), onclick: () => setMode('preview') }, isMini ? icon('eye') : null, h('span', { class: 'lbl' }, 'Preview'))),
        ib('undo', 'undo', `Undo (${MOD}+Z)`, undo, !H.undo.length || S.mode !== 'edit'),
        ib('redo', 'redo', `Redo (${MOD}+Shift+Z)`, redo, !H.redo.length || S.mode !== 'edit')),
      card,
      h('div', { class: 'nav mini-only' },
        navBtn('pubm', 'publish', 'Publish', openReview, { class: 'pubi', disabled: !n || status === 'saving', badge: n || null })),
      h('div', { class: 'sec full' }, h('h3', {}, 'Selected'), selBody),
      h('div', { class: 'sec grow full' }, h('h3', {}, h('span', {}, 'On this page'), h('span', {}, String(S.regions.length))), S.regions.length > 6 ? h('div', { class: 'findw' }, icon('search', 15), find) : null, list),
      h('div', { class: 'fill mini-only' }),
      h('div', { class: 'nav top' },
        navBtn('hist', 'history', 'History', () => openPanel('history'), { pressed: S.panel === 'history' }),
        role === 'owner' || role === 'admin' ? navBtn('team', 'team', 'Team', () => openPanel('team'), { pressed: S.panel === 'team' }) : null,
        S.session?.agent ? navBtn('agent', 'chat', 'Assistant', () => openPanel('agent'), { pressed: S.panel === 'agent' }) : null),
      h('div', { class: 'nav sfoot' },
        phone ? null : navBtn('keys', 'keys', 'Shortcuts', showShortcuts, { kb: '?' }),
        navBtn('done', 'done', 'Done editing', exitEdit),
        DEMO ? null : navBtn('out', 'out', 'Sign out', signOut)));

    ui.bar?.remove();
    ui.bar = side;
    layer.prepend(side);
    list.scrollTop = keepScroll;
    if (focusKey) {
      const f = side.querySelector(`[data-k="${CSS.escape(focusKey)}"]`);
      if (f) { f.focus({ preventScroll: true }); if (f === find) find.setSelectionRange(find.value.length, find.value.length); }
    }

    ui.sfab?.remove(); ui.sfab = null;
    if (phone && !S.drawer) {
      ui.sfab = h('button', { class: 'sfab', type: 'button', 'aria-label': 'Open editor tools', onclick: () => { S.drawer = true; hidePop(); renderBar(); } },
        icon('menu'), 'Editor', n ? h('b', {}, String(n)) : null);
      layer.append(ui.sfab);
    }
    updateChip();
  }

  const liveUrl = () => { const u = new URL(location.href); u.searchParams.delete('edit'); u.hash = ''; return u.href; };

  function toggleSide() {
    if (S.mode === 'preview') { setMode('edit'); return; }
    S.collapsed = !S.collapsed;
    store.set('srcs-cms:side', S.collapsed ? '1' : '0');
    applyLayout(true);
    renderBar();
    if (ui.pop) setTimeout(placePop, 200);
  }

  const reveal = (el) => {
    const r = el.getBoundingClientRect();
    if (r.top < 60 || r.bottom > innerHeight - 40) el.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
  };
  const flash = (el) => { el.removeAttribute('data-srcs-flash'); void el.offsetWidth; el.setAttribute('data-srcs-flash', ''); setTimeout(() => el.removeAttribute('data-srcs-flash'), 1200); };

  // Scrolls to an area from the tools list and selects it.
  function jumpTo(r) {
    if (S.mode !== 'edit') setMode('edit');
    if (narrow()) S.drawer = false;
    const el = r.type === 'list' ? (r.el.firstElementChild || r.el) : r.el;
    el.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    flash(el);
    const hit = r.type === 'list' ? locate(el) : { el: r.el, region: r, type: r.type };
    if (!hit) return;
    select(hit);
    if (r.type === 'text' || r.type === 'rich' || r.type === 'link' || r.type === 'image') {
      el.focus({ preventScroll: true });
      if (r.type !== 'image') {
        const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
        const s = getSelection(); s.removeAllRanges(); s.addRange(range);
      }
    }
    // Wait for the smooth scroll before placing the floating tools.
    setTimeout(placePop, reduceMotion() ? 0 : 350);
  }

  // Puts one area back to how it was when editing started (or since the last publish).
  function resetRegion(r) {
    restore(S.base, { ids: [regionId(r)] });
    record();
    if (S.sel?.region === r) select(r.type === 'list' ? null : { el: r.el, region: r, type: r.type }); renderBar(true);
    toast(`“${describe(r)}” is back to the published version.`, null, { action: { label: 'Undo', run: undo } });
  }

  function markDirty(r, on) {
    const els = r.type === 'list' ? [r.el] : [r.el, ...r.mirrors];
    for (const el of els) on ? el.setAttribute('data-srcs-dirty', '') : el.removeAttribute('data-srcs-dirty');
  }

  // ---------------------------------------------------------------- floating tools
  function rectFor(target) { return typeof target === 'function' ? target() : target.getBoundingClientRect(); }
  function place(pop, target, prefer = 'above') {
    const r = rectFor(target);
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let top = prefer === 'above' ? r.top - ph - 12 : r.bottom + 12;
    if (top < 8) top = r.bottom + 12;
    if (top + ph > innerHeight - 8) top = Math.max(8, r.top - ph - 12);
    // Keep it on screen even for very tall areas.
    top = Math.min(Math.max(8, top), Math.max(8, innerHeight - ph - 8));
    const minLeft = sideWidth() + 8;
    const left = Math.min(Math.max(minLeft, r.left), innerWidth - pw - 8);
    pop.style.top = top + 'px';
    pop.style.left = Math.max(8, left) + 'px';
  }
  function placePop() { if (ui.pop && ui.popFor) place(ui.pop, ui.popAt || ui.popFor, ui.popPrefer); updateChip(); }

  function showPop(el, build, { prefer = 'above', kind = '', form = false, at = null } = {}) {
    ui.pop?.remove();
    ui.pop = h('div', { class: 'pop' + (form ? ' form' : ''), role: form ? 'dialog' : 'toolbar', 'aria-label': 'Edit options' });
    ui.pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); hidePop(); el.focus?.({ preventScroll: true }); } });
    build(ui.pop);
    layer.append(ui.pop);
    ui.popFor = el; ui.popKind = kind; ui.popPrefer = prefer; ui.popAt = at;
    place(ui.pop, at || el, prefer);
  }

  function hidePop() { ui.pop?.remove(); ui.pop = null; ui.popFor = null; ui.popKind = null; ui.popAt = null; }

  addEventListener('scroll', () => { placePop(); hideHover(); }, { passive: true, capture: true });
  addEventListener('resize', placePop);

  const keepSel = (e) => e.preventDefault(); // toolbar buttons must not steal the text selection
  const tb = (ic, title, fn, pressed, label) => h('button', { type: 'button', class: 'tb', title, 'aria-label': title, 'aria-pressed': pressed == null ? null : String(!!pressed), onmousedown: keepSel, onclick: fn }, icon(ic, 16), label || null);

  const cmd = (name, arg) => { document.execCommand(name, false, arg); afterInput(); };

  function selRange(el) {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0);
    return el.contains(r.commonAncestorContainer) ? r : null;
  }
  function anchorAt(el) {
    const r = selRange(el);
    if (!r) return null;
    const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    const a = n?.closest('a');
    return a && el.contains(a) && a !== el ? a : null;
  }
  function richState(el) {
    const r = selRange(el);
    const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
    const a = anchorAt(el);
    return { b: q('bold'), i: q('italic'), ul: q('insertUnorderedList'), a: a ? a.getAttribute('href') || '' : null, sel: !!(r && !r.collapsed) };
  }
  // Toolbar sits over the selected words when there are some, otherwise over the area.
  const selRect = (el) => () => {
    const r = selRange(el);
    if (r && !r.collapsed) { const rr = r.getBoundingClientRect(); if (rr.width || rr.height) return rr; }
    return el.getBoundingClientRect();
  };

  function richTools(el) {
    const st = richState(el);
    ui.richSig = JSON.stringify(st);
    showPop(el, (p) => {
      add(p, 
        tb('bold', 'Bold', () => cmd('bold'), st.b),
        tb('italic', 'Italic', () => cmd('italic'), st.i),
        INLINE_HOST.test(el.tagName) ? null : tb('list', 'Bulleted list', () => cmd('insertUnorderedList'), st.ul),
        h('span', { class: 'sepv' }),
        st.a != null
          ? [h('span', { class: 'linkchip', title: st.a }, icon('link', 14), h('span', {}, st.a || '(no address)')),
            tb('edit', 'Edit link', () => linkPrompt(el)),
            tb('ext', 'Open link in a new tab', () => window.open(st.a, '_blank', 'noopener')),
            tb('unlink', 'Remove link', () => { const a = anchorAt(el); if (a) { a.replaceWith(...a.childNodes); afterInput(); richTools(el); } })]
          : tb('link', `Add link (${MOD}+K)`, () => linkPrompt(el)),
        h('span', { class: 'sepv' }),
        tb('clear', 'Clear formatting', () => cmd('removeFormat')));
    }, { kind: 'rich', at: selRect(el) });
  }

  let selRaf = 0;
  document.addEventListener('selectionchange', () => {
    if (!editing() || ui.popKind !== 'rich' || !S.sel || S.sel.type !== 'rich') return;
    cancelAnimationFrame(selRaf);
    selRaf = requestAnimationFrame(() => {
      if (!ui.popFor || ui.popKind !== 'rich') return;
      const sig = JSON.stringify(richState(ui.popFor));
      if (sig !== ui.richSig) richTools(ui.popFor); else placePop();
    });
  });

  // Pages on this site, from its own links, offered as link suggestions.
  function sitePages() {
    const seen = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      if (a.closest('[data-srcs-ui]')) continue;
      let u; try { u = new URL(a.getAttribute('href'), location.href); } catch { continue; }
      if (u.origin !== location.origin) continue;
      const p = u.pathname + u.hash;
      if (!seen.has(p)) seen.set(p, clip(a.textContent, 40));
    }
    return [...seen];
  }
  const pageList = () => h('datalist', { id: 'srcs-pages' }, sitePages().map(([p, t]) => h('option', { value: p }, t)));

  function normalizeHref(v) {
    v = v.trim();
    if (!v) return v;
    if (/^(https?:|mailto:|tel:|\/|#)/i.test(v)) return v;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'mailto:' + v;
    if (/^\+?[\d\s().-]{7,}$/.test(v)) return 'tel:' + v.replace(/[^\d+]/g, '');
    return 'https://' + v;
  }
  const hrefOk = (v) => /^(https?:\/\/[^\s]+|mailto:\S+|tel:\S+|\/\S*|#\S*)$/i.test(v.trim());

  function linkPrompt(el) {
    const sel = getSelection();
    let range = selRange(el)?.cloneRange() || null;
    const existing = anchorAt(el);
    if (!existing && (!range || range.collapsed)) { toast('Select the words to link first.'); return; }
    showPop(el, (p) => {
      const input = h('input', { type: 'url', placeholder: 'https://… or /page', 'aria-label': 'Link address', list: 'srcs-pages', value: existing?.getAttribute('href') || '' });
      const err = h('div', { class: 'note' }, 'Pick a page on this site, paste a web address, or type an email or phone number.');
      const apply = () => {
        const v = normalizeHref(input.value);
        if (!v) return;
        if (!hrefOk(v)) { err.className = 'err'; err.textContent = 'That doesn’t look like a web address.'; return; }
        el.focus({ preventScroll: true });
        if (existing) { existing.setAttribute('href', v); afterInput(); }
        else { sel.removeAllRanges(); sel.addRange(range); cmd('createLink', v); }
        richTools(el);
      };
      add(p, pageList(), h('label', {}, existing ? 'Change link' : 'Link to', input), err,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn go sm', onclick: apply }, existing ? 'Update link' : 'Add link'), h('button', { type: 'button', class: 'btn sm', onclick: () => { el.focus({ preventScroll: true }); if (range) { sel.removeAllRanges(); sel.addRange(range); } richTools(el); } }, 'Cancel')));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
      setTimeout(() => { input.focus(); input.select(); }, 0);
    }, { kind: 'richlink', form: true, at: selRect(el) });
  }

  function linkTools(el) {
    showPop(el, (p) => {
      const input = h('input', { type: 'text', value: el.getAttribute('href') || '', 'aria-label': 'Button link', list: 'srcs-pages', placeholder: '/page or https://…' });
      const note = h('div', { class: 'note' }, 'Edit the words on the button directly. Choose a page on this site or paste a web address.');
      const check = () => {
        const ok = hrefOk(input.value);
        note.className = ok ? 'note' : 'err';
        note.textContent = ok ? 'Edit the words on the button directly. Choose a page on this site or paste a web address.' : 'Start with https://, /, mailto: or tel:.';
      };
      input.addEventListener('input', () => { el.setAttribute('href', input.value.trim()); afterInput(input); check(); });
      input.addEventListener('change', () => { const v = normalizeHref(input.value); if (v !== input.value.trim()) { input.value = v; el.setAttribute('href', v); afterInput(); } check(); });
      add(p, pageList(), h('label', {}, 'Goes to', h('div', { class: 'row' }, input,
        h('button', { type: 'button', class: 'tb', title: 'Open in a new tab', 'aria-label': 'Open link in a new tab', onclick: () => { const v = input.value.trim(); if (hrefOk(v)) window.open(new URL(v, location.href).href, '_blank', 'noopener'); } }, icon('ext', 16)))), note);
    }, { prefer: 'above', kind: 'link', form: true });
  }

  function imageTools(el) {
    showPop(el, (p) => {
      const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/avif,image/gif', class: 'sr', 'aria-label': 'Choose image' });
      const alt = h('input', { type: 'text', value: el.getAttribute('alt') || '', placeholder: 'e.g. Chef plating pasta in our kitchen', 'aria-label': 'Alt text' });
      const msg = h('div', { class: 'note' }, `${el.naturalWidth ? `${el.naturalWidth}×${el.naturalHeight}. ` : ''}Large photos are resized and compressed for you.`);
      const bar = h('div', { class: 'prog', hidden: true }, h('i'));
      alt.addEventListener('input', () => { el.setAttribute('alt', alt.value); afterInput(alt); });
      file.addEventListener('change', () => { if (file.files[0]) replaceImage(el, file.files[0]); });
      const drop = h('div', { class: 'drop' }, 'or drop an image here');
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('on'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('on'));
      drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('on'); const f = e.dataTransfer?.files?.[0]; if (f) replaceImage(el, f); });
      ui.img = { el, msg, bar, thumb: h('img', { class: 'thumb', src: el.currentSrc || el.getAttribute('src') || '', alt: '' }) };
      add(p, 
        ui.img.thumb,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn go sm', onclick: () => file.click() }, icon('image', 15), 'Replace image'), file),
        drop, bar, msg,
        h('label', {}, 'Describe the image (alt text, required)', alt),
        h('div', { class: 'note' }, 'Read aloud by screen readers and used by Google. Say what’s in the photo.'));
    }, { prefer: 'below', kind: 'image', form: true });
  }

  async function replaceImage(el, f) {
    if (!/^image\//.test(f.type)) { toast('That file isn’t an image.', 'error'); return; }
    const hit = locate(el);
    if (hit && (!S.sel || S.sel.el !== el)) select(hit);
    const st = () => (ui.img && ui.img.el === el ? ui.img : null);
    const say = (text, cls = 'note') => { const u = st(); if (u) { u.msg.className = cls; u.msg.textContent = text; } };
    const prog = (v) => { const u = st(); if (!u) return; u.bar.hidden = v == null; if (v != null) { u.bar.firstChild.style.animation = 'none'; u.bar.firstChild.style.left = '0'; u.bar.firstChild.style.width = Math.round(v * 100) + '%'; } };
    say('Optimizing…'); prog(0);
    try {
      const out = await (DEMO ? uploadImageDemo(f) : uploadImage(f, (v) => { prog(v); say(`Uploading… ${Math.round(v * 100)}%`); }));
      el.removeAttribute('srcset');
      el.closest('picture')?.querySelectorAll('source').forEach((s) => s.remove());
      el.setAttribute('src', out.url);
      el.setAttribute('width', String(out.width));
      el.setAttribute('height', String(out.height));
      prog(null);
      say(`Uploaded · ${out.width}×${out.height}, ${Math.round(out.bytes / 1024)} KB`);
      const u = st(); if (u) u.thumb.src = out.url;
      afterInput();
      if (!(el.getAttribute('alt') || '').trim()) toast('Now describe the new image in the alt text box.');
      placePop();
    } catch (e) {
      prog(null);
      say(e.message || 'Upload failed', 'err');
      if (!st()) toast(e.message || 'Upload failed', 'error');
    }
  }

  function listTools(item, region) {
    showPop(item, (p) => {
      const kids = () => [...region.el.children];
      const refresh = () => { afterInput(); listTools(item, region); flash(item); };
      const i = kids().indexOf(item);
      add(p, 
        h('span', { class: 'ctr' }, `Item ${i + 1} of ${kids().length}`),
        h('span', { class: 'sepv' }),
        tb('up', 'Move up', () => { if (item.previousElementSibling) { item.parentNode.insertBefore(item, item.previousElementSibling); refresh(); } }),
        tb('down', 'Move down', () => { if (item.nextElementSibling) { item.parentNode.insertBefore(item.nextElementSibling, item); refresh(); } }),
        tb('copy', 'Duplicate item', () => { const c = item.cloneNode(true); c.querySelectorAll('[data-srcs-ed]').forEach((x) => x.setAttribute('data-srcs-ed', '')); c.removeAttribute('data-srcs-ed'); item.after(c); afterInput(); select(locate(c)); flash(c); }, null, 'Duplicate'),
        tb('trash', 'Delete item', () => {
          if (kids().length <= 1) { toast('A list needs at least one item.'); return; }
          item.remove(); hidePop(); S.sel = null; afterInput();
          toast('Item deleted.', null, { action: { label: 'Undo', run: undo } });
        }));
    }, { prefer: 'above', kind: 'item' });
  }

  // Hover label: says what an area is before you click it.
  function showHover(hit) {
    if (!hit || hit.el === S.sel?.el || narrow()) { hideHover(); return; }
    const r = hit.region;
    const name = hit.field ? fieldName(hit.field) : hit.type === 'item' ? 'List item' : describe(r);
    if (!ui.hover) { ui.hover = h('div', { class: 'hover-tag', 'aria-hidden': 'true' }); layer.append(ui.hover); }
    ui.hover.replaceChildren(); add(ui.hover, name, r.global ? h('span', {}, ' · every page') : null);
    const rect = hit.el.getBoundingClientRect();
    ui.hover.style.left = Math.max(sideWidth() + 4, rect.left - 4) + 'px';
    ui.hover.style.top = Math.max(4, rect.top - 26) + 'px';
    ui.hover.hidden = false;
  }
  function hideHover() { if (ui.hover) ui.hover.hidden = true; }

  // Live character count beside the area being typed in.
  function updateChip() {
    const sel = S.sel;
    const r = sel?.region;
    if (!editing() || !r || !r.max || r.type !== 'text' || sel.field || sel.type === 'item') { ui.chip?.remove(); ui.chip = null; return; }
    const len = (r.el.textContent || '').trim().length;
    if (!ui.chip) { ui.chip = h('div', { class: 'chip', 'aria-hidden': 'true' }); layer.append(ui.chip); }
    ui.chip.className = 'chip' + (len > r.max ? ' over' : '');
    ui.chip.textContent = `${len}/${r.max}`;
    const rect = sel.el.getBoundingClientRect();
    ui.chip.style.left = Math.min(innerWidth - 60, rect.right - ui.chip.offsetWidth + 4) + 'px';
    ui.chip.style.top = Math.min(innerHeight - 24, rect.bottom + 8) + 'px';
  }

  // ---------------------------------------------------------------- selection & input
  function locate(target) {
    if (!(target instanceof Element) || target.closest('[data-srcs-ui]')) return null;
    const field = target.closest('[data-cms-field]');
    if (field) {
      const listEl = field.closest('[data-cms-type="list"]');
      const region = listEl && regionFor(listEl);
      if (region) return { el: field, region, field: field.getAttribute('data-cms-field'), type: typeOf(field), item: [...listEl.children].find((c) => c.contains(field)) };
    }
    const el = target.closest('[data-cms],[data-cms-global]');
    if (el) {
      const region = regionFor(el);
      if (region && region.type !== 'list') return { el, region, type: region.type };
    }
    const listItem = target.closest('[data-cms-type="list"] > *');
    if (listItem) {
      const region = regionFor(listItem.parentElement);
      if (region) return { el: listItem, region, type: 'item', item: listItem };
    }
    return null;
  }

  function select(hit) {
    document.querySelectorAll('[data-srcs-ed="sel"]').forEach((e) => e.setAttribute('data-srcs-ed', ''));
    S.sel = hit;
    hideHover();
    if (!hit) { hidePop(); renderBar(); return; }
    if (hit.el.hasAttribute('data-srcs-ed')) hit.el.setAttribute('data-srcs-ed', 'sel');
    if (hit.type === 'rich') richTools(hit.el);
    else if (hit.type === 'link') linkTools(hit.el);
    else if (hit.type === 'image') imageTools(hit.el);
    else if (hit.item) listTools(hit.item, hit.region);
    else hidePop();
    renderBar();
  }

  function afterInput(typedIn) {
    const sel = S.sel;
    if (sel && !sel.field && sel.region.mirrors.length) {
      const src = sel.el;
      for (const m of [sel.region.el, ...sel.region.mirrors]) {
        if (m === src) continue;
        if (sel.region.type === 'rich') m.innerHTML = src.innerHTML; else if (sel.region.type !== 'image') m.textContent = src.textContent;
      }
    }
    record(typedIn ? typingKey(typedIn) : null);
    renderBar();
    updateChip();
  }

  const editing = () => S.mode === 'edit';
  const typingKeys = new WeakMap();
  let typingN = 0;
  const typingKey = (el) => { if (!typingKeys.has(el)) typingKeys.set(el, ++typingN); return typingKeys.get(el); };

  document.addEventListener('click', (e) => {
    if (!editing() || e.composedPath().includes(host)) return;
    const hit = locate(e.target);
    // Links and buttons on the page must not navigate while editing.
    if (e.target.closest('a, button, [type=submit]')) e.preventDefault();
    if (S.drawer) { S.drawer = false; if (!hit) renderBar(); }
    if (hit) {
      if (!S.sel || S.sel.el !== hit.el) select(hit);
      else if (hit.type === 'rich') richTools(hit.el);
    } else {
      select(null);
    }
  }, true);

  document.addEventListener('mouseover', (e) => { if (editing() && !e.composedPath().includes(host)) showHover(locate(e.target)); });
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget || !(e.relatedTarget instanceof Element) || !locate(e.relatedTarget)) hideHover(); });

  document.addEventListener('submit', (e) => { if (editing()) e.preventDefault(); }, true);

  document.addEventListener('focusin', (e) => {
    if (!editing() || e.composedPath().includes(host)) return;
    const hit = locate(e.target);
    if (hit && (!S.sel || S.sel.el !== hit.el)) select(hit);
  });

  // Some keyboards, extensions and IMEs still sneak line breaks into single-line fields.
  const blockCount = new WeakMap();
  const blocks = (el) => el.querySelectorAll('div,p,br').length;
  function normalizePlain(hit) {
    const el = hit.el;
    if (!blockCount.has(el)) blockCount.set(el, 0);
    if (blocks(el) <= blockCount.get(el)) return;
    const multi = hit.type === 'text' && isMultiline(el);
    el.textContent = multi ? el.innerText.replace(/\r/g, '') : el.innerText.replace(/\s*[\r\n]+\s*/g, ' ').trimEnd();
    blockCount.set(el, 0);
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  document.addEventListener('input', (e) => {
    if (!editing()) return;
    const hit = locate(e.target);
    if (!hit) return;
    if (hit.type === 'text' || hit.type === 'link') normalizePlain(hit);
    afterInput(hit.el);
  });

  const inEditable = (e) => { const t = e.composedPath()[0]; return t instanceof Element && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); };

  document.addEventListener('keydown', (e) => {
    if (S.mode !== 'edit' && S.mode !== 'preview') return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    const inUi = e.composedPath().includes(host);
    if (mod && k === 's') { e.preventDefault(); publishShortcut(); return; }
    if (mod && e.key === '\\') { e.preventDefault(); if (narrow()) { S.drawer = !S.drawer; renderBar(); } else toggleSide(); return; }
    // Undo/redo covers every kind of change (typing, images, links, list items), across areas.
    if (mod && !e.altKey && (k === 'z' || k === 'y') && editing() && !(inUi && inEditable(e))) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) redo(); else undo();
      return;
    }
    if (e.key === 'Escape') {
      if (shadow.querySelector('.scrim')) return;
      if (S.panel) closePanel(); else if (S.drawer) { S.drawer = false; renderBar(); } else { document.activeElement?.blur?.(); select(null); }
      return;
    }
    if (e.key === '?' && !inEditable(e) && !mod) { e.preventDefault(); showShortcuts(); return; }
    if (!editing() || inUi) return;
    const hit = locate(e.target);
    if (!hit) return;
    if (hit.type === 'image' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); imageTools(hit.el); }
    if (hit.type === 'rich' && mod && k === 'k') { e.preventDefault(); linkPrompt(hit.el); }
  }, true);

  // Line breaks and formatting are controlled here rather than on keydown, so it also
  // works with phone keyboards and IME input.
  document.addEventListener('beforeinput', (e) => {
    if (!editing()) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') { e.preventDefault(); e.inputType === 'historyUndo' ? undo() : redo(); return; }
    const hit = locate(e.target);
    if (!hit) return;
    const plain = hit.type === 'text' || hit.type === 'link';
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      if (plain) {
        e.preventDefault();
        if (hit.type === 'text' && isMultiline(hit.el)) document.execCommand('insertText', false, '\n');
      } else if (hit.type === 'rich' && e.inputType === 'insertParagraph' && INLINE_HOST.test(hit.el.tagName)) {
        e.preventDefault();
        document.execCommand('insertLineBreak');
      }
      return;
    }
    if (plain && /^format/.test(e.inputType)) e.preventDefault();
    if (e.inputType === 'insertFromDrop') e.preventDefault();
  }, true);

  // Pasted formatting is cleaned: formatted areas keep bold, italic, links and lists;
  // everything else becomes plain text. The server sanitizes again on publish.
  function cleanHtml(html, inlineOnly) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const out = document.createElement('div');
    const KEEP = inlineOnly ? /^(B|STRONG|I|EM|A|BR)$/ : /^(B|STRONG|I|EM|A|BR|UL|OL|LI|P)$/;
    const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|TR|SECTION|ARTICLE)$/;
    const walk = (node, into) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { into.append(n.textContent.replace(/\s+/g, ' ')); continue; }
        if (n.nodeType !== 1 || /^(SCRIPT|STYLE|META|LINK|TITLE|IMG|SVG|IFRAME|OBJECT|VIDEO|AUDIO|TEMPLATE)$/.test(n.tagName)) continue;
        if (KEEP.test(n.tagName)) {
          const c = document.createElement(n.tagName === 'B' ? 'strong' : n.tagName === 'I' ? 'em' : n.tagName.toLowerCase());
          if (n.tagName === 'A') { const href = n.getAttribute('href') || ''; if (!hrefOk(href)) { walk(n, into); continue; } c.setAttribute('href', href); }
          walk(n, c);
          into.append(c);
        } else {
          walk(n, into);
          if (BLOCK.test(n.tagName) && into.lastChild && into.lastChild.nodeName !== 'BR') into.append(document.createElement('br'));
        }
      }
    };
    walk(doc.body, out);
    while (out.lastChild?.nodeName === 'BR') out.lastChild.remove();
    return out.innerHTML;
  }

  document.addEventListener('paste', (e) => {
    if (!editing()) return;
    const hit = locate(e.target) || (S.sel?.type === 'image' ? S.sel : null);
    if (!hit) return;
    const cd = e.clipboardData || window.clipboardData;
    if (hit.type === 'image') {
      const f = [...(cd.files || [])].find((x) => /^image\//.test(x.type));
      if (f) { e.preventDefault(); replaceImage(hit.el, f); }
      return;
    }
    e.preventDefault();
    const html = cd.getData('text/html');
    if (hit.type === 'rich' && html) {
      const tidy = cleanHtml(html, INLINE_HOST.test(hit.el.tagName));
      // Only use the HTML when it carries formatting worth keeping.
      if (/</.test(tidy)) { document.execCommand('insertHTML', false, tidy); return; }
    }
    let text = cd.getData('text/plain') || '';
    if (hit.type !== 'rich' && !(hit.type === 'text' && isMultiline(hit.el))) text = text.replace(/\s*\n\s*/g, ' ');
    document.execCommand('insertText', false, text);
  }, true);

  document.addEventListener('dragstart', (e) => { if (editing() && locate(e.target)) e.preventDefault(); }, true);

  // Drag a photo from the computer straight onto an image on the page.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dropEl = null;
  const setDrop = (el) => { if (dropEl === el) return; dropEl?.removeAttribute('data-srcs-drop'); dropEl = el; el?.setAttribute('data-srcs-drop', ''); };
  document.addEventListener('dragover', (e) => {
    if (!editing() || !hasFiles(e)) return;
    e.preventDefault();
    const hit = locate(e.target);
    const img = hit && hit.type === 'image' ? hit.el : null;
    e.dataTransfer.dropEffect = img ? 'copy' : 'none';
    setDrop(img);
  }, true);
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) setDrop(null); }, true);
  document.addEventListener('drop', (e) => {
    if (!editing() || !hasFiles(e)) return;
    e.preventDefault();
    const el = dropEl;
    setDrop(null);
    const f = e.dataTransfer.files[0];
    if (el && f) replaceImage(el, f); else toast('Drop the photo onto one of the outlined images.');
  }, true);

  addEventListener('beforeunload', (e) => {
    if (!DEMO && S.mode !== 'off' && S.mode !== 'idle' && S.regions.some(isDirty)) { saveDraft(); e.preventDefault(); e.returnValue = ''; }
  });

  // ---------------------------------------------------------------- images
  async function decode(file) {
    if ('createImageBitmap' in window) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {}
      try { return await createImageBitmap(file); } catch {}
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { URL.revokeObjectURL(url); }
  }

  const toBlob = (canvas, type, q) => new Promise((r) => canvas.toBlob(r, type, q));

  async function optimize(file) {
    if (file.type === 'image/gif') return { blob: file, type: file.type, width: 0, height: 0 };
    const img = await decode(file);
    const w0 = img.width, h0 = img.height;
    if (!w0 || !h0) throw new Error('That file doesn’t look like an image');
    const scale = Math.min(1, MAX_W / w0);
    const width = Math.round(w0 * scale), height = Math.round(h0 * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    let blob = await toBlob(canvas, 'image/webp', 0.82);
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', 0.85);
    if (scale === 1 && /^image\/(jpeg|webp)$/.test(file.type) && file.size < blob.size) blob = file;
    return { blob, type: blob.type, width, height };
  }

  // XHR rather than fetch, for upload progress.
  function put(url, headers, body, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', url);
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      if (onProgress) x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error('Upload failed. Try again.')));
      x.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
      x.send(body);
    });
  }

  async function uploadImage(file, onProgress) {
    if (file.size > 30 * 1024 * 1024) throw new Error('That image is over 30 MB. Use a smaller file.');
    const out = await optimize(file);
    if (out.blob.size > 10 * 1024 * 1024) throw new Error('That image is still over 10 MB after optimizing.');
    const ticket = await api('POST', '/api/upload-url', { site: SITE, contentType: out.type, bytes: out.blob.size, width: out.width, height: out.height });
    const form = new FormData();
    form.append('cacheControl', '31536000');
    form.append('', out.blob);
    await put(ticket.uploadUrl, { ...(ticket.headers || {}), 'x-upsert': 'false' }, form, onProgress);
    let { width, height } = out;
    if (!width) { const img = await decode(file); width = img.width; height = img.height; }
    return { url: ticket.publicUrl, width, height, bytes: out.blob.size };
  }

  async function uploadImageDemo(file) {
    const out = await optimize(file);
    let { width, height } = out;
    if (!width) { const img = await decode(file); width = img.width; height = img.height; }
    return { url: URL.createObjectURL(out.blob), width, height, bytes: out.blob.size };
  }

  // ---------------------------------------------------------------- publish
  function collect() {
    return S.regions.filter(isDirty).map((r) => ({
      key: r.key, global: r.global, type: r.type,
      value: r.type === 'list' ? listValue(r) : valueOf(r.el, r.type),
    }));
  }

  function problems() {
    const out = [];
    for (const r of S.regions.filter(isDirty)) {
      const name = describe(r);
      if (r.max && r.type === 'text' && r.el.textContent.trim().length > r.max) out.push({ r, msg: `“${name}” is over ${r.max} characters.` });
      if (r.type === 'text' && !r.el.textContent.trim()) out.push({ r, msg: `“${name}” is empty.` });
      if (r.type === 'image' && !(r.el.getAttribute('alt') || '').trim()) out.push({ r, msg: `Describe the image “${name}” (alt text).` });
      if (r.type === 'link') {
        const href = (r.el.getAttribute('href') || '').trim();
        if (!/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(href)) out.push({ r, msg: `“${name}” needs a link starting with https://, /, mailto: or tel:.` });
        if (!r.el.textContent.trim()) out.push({ r, msg: `“${name}” has no words on it.` });
      }
      if (r.type === 'list') {
        for (const img of r.el.querySelectorAll('img[data-cms-field]')) if (!(img.getAttribute('alt') || '').trim()) { out.push({ r, msg: `Describe every image in “${name}” (alt text).` }); break; }
      }
    }
    return out;
  }

  // Word-level before/after, so a client can see exactly what will change.
  function wordDiff(a, b) {
    const A = a.split(/(\s+)/), B = b.split(/(\s+)/);
    if (A.length * B.length > 250000) return [h('del', {}, a), ' ', h('ins', {}, b)];
    const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    const push = (tag, s) => { const last = out[out.length - 1]; if (last && last.tag === tag) last.s += s; else out.push({ tag, s }); };
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { push('', A[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) push('del', A[i++]); else push('ins', B[j++]);
    }
    while (i < n) push('del', A[i++]);
    while (j < m) push('ins', B[j++]);
    return out.map((x) => (x.tag ? h(x.tag, {}, x.s) : x.s));
  }
  const textOfHtml = (html) => { const d = document.createElement('div'); d.innerHTML = (html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|div)>/gi, '\n'); return d.textContent.replace(/\n{3,}/g, '\n\n').trim(); };

  function changeCard(r, close) {
    const was = S.base[regionId(r)] || { attrs: {} };
    let detail;
    if (r.type === 'image') {
      detail = h('div', { class: 'ba' }, h('img', { src: was.attrs.src || '', alt: 'Before' }), icon('arrow', 16), h('img', { src: r.el.getAttribute('src') || '', alt: 'After' }));
      if ((was.attrs.alt || '') !== (r.el.getAttribute('alt') || '')) detail = [detail, h('div', { class: 'diff' }, 'Description: ', wordDiff(was.attrs.alt || '', r.el.getAttribute('alt') || ''))];
    } else if (r.type === 'list') {
      const before = h('div'); before.innerHTML = was.html || '';
      detail = h('div', { class: 'diff' }, `${plural(before.children.length, 'item')} → ${plural(r.el.children.length, 'item')}. `, wordDiff([...before.children].map((c) => clip(c.textContent, 40)).join(' · '), [...r.el.children].map((c) => clip(c.textContent, 40)).join(' · ')));
    } else {
      detail = [h('div', { class: 'diff' }, wordDiff(textOfHtml(was.html), r.type === 'rich' ? textOfHtml(r.el.innerHTML) : (r.multiline ? r.el.innerText : r.el.textContent).trim()))];
      if (r.type === 'link' && (was.attrs.href || '') !== (r.el.getAttribute('href') || '')) detail.push(h('div', { class: 'diff' }, 'Goes to: ', h('del', {}, was.attrs.href || '(none)'), ' ', h('ins', {}, r.el.getAttribute('href') || '(none)')));
      if (r.type === 'rich' && textOfHtml(was.html) === textOfHtml(r.el.innerHTML)) detail.push(h('div', { class: 'muted' }, 'Formatting or links changed.'));
    }
    return h('div', { class: 'chg' },
      h('div', { class: 'hd' }, icon(r.type === 'rich' ? 'rich' : r.type, 15), h('b', {}, describe(r), r.global ? h('span', { class: 'tag hot', style: 'margin-left:6px' }, 'Every page') : null),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { close(false); jumpTo(r); } }, 'Show'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { close(false); resetRegion(r); if (S.regions.some(isDirty)) setTimeout(openReview, 50); } }, 'Undo')),
      detail);
  }

  async function openReview() {
    if (S.mode !== 'edit' && S.mode !== 'preview') return;
    if (S.status === 'saving') return;
    const dirty = S.regions.filter(isDirty);
    if (!dirty.length) { toast('No changes to publish yet.'); return; }
    hidePop();
    const issues = problems();
    const ok = await dialog({
      title: `Review ${plural(dirty.length, 'change')}`,
      wide: true,
      ok: `Publish ${plural(dirty.length, 'change')}`,
      cancel: 'Keep editing',
      okDisabled: issues.length > 0,
      build: (close) => h('div', { class: 'scroll' },
        issues.length ? h('div', { class: 'issues', role: 'alert' }, h('b', {}, 'Fix before publishing'),
          issues.map((x) => h('div', { class: 'is' }, h('span', {}, x.msg), h('button', { class: 'btn sm', type: 'button', onclick: () => { close(false); jumpTo(x.r); } }, 'Fix')))) : null,
        h('p', {}, 'These go live on your website about a minute after you publish. You can undo any publish from History.'),
        dirty.map((r) => changeCard(r, close))),
    });
    if (ok) publish();
  }

  // ⌘S publishes straight away; if something needs fixing it opens the review instead.
  function publishShortcut() {
    if (!S.regions.some(isDirty)) { toast('No changes to publish yet.'); return; }
    if (problems().length) openReview(); else publish();
  }

  async function publish() {
    if (S.mode !== 'edit' && S.mode !== 'preview') return;
    if (S.status === 'saving') return;
    const changes = collect();
    if (!changes.length) { toast('No changes to publish yet.'); return; }
    const issues = problems();
    if (issues.length) { toast(issues[0].msg, 'error'); return; }
    S.status = 'saving';
    hidePop();
    renderBar();
    try {
      const r = await api('POST', '/api/publish', { site: SITE, file: S.session.file, baseSha: S.session.sha, path: location.pathname, changes });
      S.session.sha = r.sha;
      S.regions.forEach(snapshot);
      S.base = capture();
      clearDraft();
      if (!r.commit) { S.status = 'idle'; renderBar(); toast('Already up to date.'); return; }
      S.commit = r.commit;
      S.status = 'building';
      renderBar();
      watch(r.commit);
    } catch (e) {
      S.status = 'idle';
      renderBar();
      if (e.status === 409 && e.data?.code === 'conflict') {
        saveDraft();
        const ok = await dialog({ title: 'This page changed', body: 'Someone published changes to this page after you opened it. Reload to get the latest version. Your changes are kept on this device and you can restore them after reloading.', ok: 'Reload page', cancel: 'Not now' });
        if (ok) { S.regions.forEach(snapshot); location.reload(); }
      } else if (e.status === 401) {
        saveDraft();
        signInAgain();
      } else toast(e.message, 'error', { action: { label: 'Try again', run: publish } });
    }
  }

  async function watch(commit, { onLive } = {}) {
    for (let i = 0; i < 75; i++) {
      await sleep(DEMO ? 1200 : i < 3 ? 6000 : 4000);
      if (S.commit !== commit) return; // a newer publish took over
      let state;
      try { state = (await api('GET', `/api/status?site=${encodeURIComponent(SITE)}&commit=${commit}`)).state; } catch { continue; }
      if (state === 'live') {
        S.status = 'live'; renderBar();
        onLive ? onLive() : toast('Your changes are live.', null, DEMO ? {} : { action: { label: 'View page', run: () => window.open(liveUrl(), '_blank', 'noopener') } });
        setTimeout(() => { if (S.commit === commit && S.status === 'live') { S.status = 'idle'; renderBar(); } }, 12000);
        return;
      }
      if (state === 'failed') {
        S.status = 'failed'; renderBar();
        toast('The site couldn’t be rebuilt. Your edit is saved in History; Sync Race Studios has been notified by the build system.', 'error');
        return;
      }
    }
    if (S.commit === commit) { S.status = 'idle'; renderBar(); toast('Still publishing. Check the live site in a few minutes.'); }
  }

  // Discarding is one undoable step, so no confirmation is needed.
  function discard() {
    const ids = S.regions.filter(isDirty).map(regionId);
    if (!ids.length) return;
    hidePop();
    restore(S.base, { ids });
    S.sel = null;
    record();
    renderBar(true);
    toast(`Discarded ${plural(ids.length, 'change')}.`, null, { action: { label: 'Undo', run: undo } });
  }

  // ---------------------------------------------------------------- panels
  function closePanel() { const was = S.panel; ui.panel?.remove(); ui.panel = null; S.panel = null; if (was) renderBar(); }

  function panelShell(title) {
    closePanel();
    const body = h('div', { class: 'body' }, h('div', { class: 'empty' }, 'Loading…'));
    ui.panel = h('aside', { class: 'panel', role: 'dialog', 'aria-label': title },
      h('header', {}, h('h2', {}, title), h('button', { class: 'ib', type: 'button', 'aria-label': 'Close', title: 'Close (Esc)', onclick: closePanel }, icon('close'))),
      body);
    layer.append(ui.panel);
    return body;
  }

  async function openPanel(kind) {
    hidePop();
    if (S.panel === kind) { closePanel(); return; }
    if (kind === 'history') await historyPanel(); else if (kind === 'agent') await agentPanel(); else await teamPanel();
    S.panel = kind;
    if (narrow()) S.drawer = false;
    renderBar();
  }

  // History names areas the way the editor does, groups by day, and can show just this page.
  async function historyPanel(scope = 'page') {
    const body = panelShell('History');
    const me = S.session?.user?.email;
    const nameOf = (key) => { const r = S.regions.find((x) => x.key === key); return r ? describe(r) : pretty(key); };
    try {
      const { edits } = await api('GET', `/api/history?site=${encodeURIComponent(SITE)}`);
      const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' },
        h('button', { type: 'button', 'aria-pressed': String(scope === 'page'), onclick: () => historyPanel('page') }, 'This page'),
        h('button', { type: 'button', 'aria-pressed': String(scope === 'all'), onclick: () => historyPanel('all') }, 'All pages'));
      const shown = scope === 'page' ? edits.filter((e) => (e.page_path || '/') === location.pathname || (e.files || []).length > 1) : edits;
      body.replaceChildren(filters);
      if (!shown.length) { body.append(h('div', { class: 'empty' }, scope === 'page' && edits.length ? 'No edits to this page yet. Switch to All pages to see the rest.' : 'No edits yet. Published changes will show here, and any of them can be undone.')); return; }
      let day = '';
      for (const e of shown) {
        const d = dayLabel(e.created_at);
        if (d !== day) { day = d; body.append(h('div', { class: 'day' }, d)); }
        const names = [...new Set((e.regions || []).map(nameOf))];
        const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
        const page = e.page_path && e.page_path !== '/' ? e.page_path : 'Home';
        const what = e.kind === 'revert' ? `Restored an earlier version of ${page}` : `Changed ${list || 'content'}${scope === 'all' || (e.page_path || '/') !== location.pathname ? ` on ${page}` : ''}`;
        body.append(h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('span', {}, e.editor_email === me ? 'You' : e.editor_email || 'Unknown'), h('span', { title: fmtDate(e.created_at) }, fmtTime(e.created_at))),
          h('div', { class: 'what' }, what),
          (e.files || []).length > 1 ? h('div', { class: 'muted' }, `Updated ${plural(e.files.length, 'page')}`) : null,
          e.commit_sha ? h('div', { class: 'acts' }, h('button', { class: 'btn sm', type: 'button', onclick: () => revert(e) }, icon('undo', 14), 'Undo this')) : null));
      }
    } catch (e) {
      body.replaceChildren(h('div', { class: 'empty' }, e.message));
    }
  }

  async function revert(e) {
    const ok = await dialog({
      title: 'Undo this edit?',
      body: `This restores ${e.files?.length > 1 ? 'the affected pages' : 'the page'} to how ${e.files?.length > 1 ? 'they were' : 'it was'} just before ${fmtDate(e.created_at)}. Any changes made to the same ${e.files?.length > 1 ? 'pages' : 'page'} after that are undone too.`,
      ok: 'Undo edit',
    });
    if (!ok) return;
    try {
      const r = await api('POST', '/api/revert', { site: SITE, editId: e.id });
      closePanel();
      if (!r.commit) { toast(r.message || 'Nothing to restore.'); return; }
      if (DEMO) { S.regions.forEach(snapshot); S.base = capture(); histReset(); }
      S.commit = r.commit; S.status = 'building'; renderBar();
      watch(r.commit, { onLive: DEMO ? () => toast('Restored. The page is back to how it was before that edit.') : async () => {
        const go = await dialog({ title: 'Restored', body: 'The earlier version is live. Reload to see it here.', ok: 'Reload', cancel: 'Later' });
        if (go) { S.regions.forEach((x) => { x.orig = current(x); }); clearDraft(); location.reload(); }
      } });
    } catch (err) { toast(err.message, 'error'); }
  }

  async function teamPanel() {
    const body = panelShell('Team');
    const role = S.session.user.role;
    const load = async () => {
      try {
        const { members, you } = await api('GET', `/api/members?site=${encodeURIComponent(SITE)}`);
        const email = h('input', { type: 'email', required: true, placeholder: 'name@business.com', 'aria-label': 'Email address', autocomplete: 'off' });
        const roleSel = role === 'admin' ? h('select', { 'aria-label': 'Role' }, h('option', { value: 'editor' }, 'Editor'), h('option', { value: 'owner' }, 'Owner')) : null;
        const send = h('button', { class: 'btn go', type: 'submit' }, 'Send invite');
        const form = h('form', { onsubmit: async (ev) => {
          ev.preventDefault();
          send.disabled = true; send.textContent = 'Sending…';
          try {
            const r = await api('POST', '/api/members', { site: SITE, email: email.value, role: roleSel ? roleSel.value : 'editor' });
            toast(r.invited ? `Invite sent to ${email.value}.` : `${email.value} can now edit this site.`);
            load();
          } catch (err) { toast(err.message, 'error'); send.disabled = false; send.textContent = 'Send invite'; }
        } },
          h('div', { style: 'font-size:13px;color:#4A443E;line-height:1.5' }, 'Invite someone to edit this site. They’ll get an email with a sign-in link. Editors can change content; owners can also manage the team.'),
          email, roleSel, send);
        body.replaceChildren(form);
        for (const m of members) {
          body.append(h('div', { class: 'item' },
            h('div', { class: 'meta' }, h('span', { class: 'tag' }, m.role === 'owner' ? 'Owner' : 'Editor'), h('span', {}, m.user_id === you ? 'You' : m.pending ? 'Invite not accepted yet' : '')),
            h('div', { class: 'what' }, m.email),
            m.user_id !== you ? h('div', { class: 'acts' },
              h('button', { class: 'btn sm', type: 'button', onclick: async (ev) => {
                const b = ev.currentTarget; b.disabled = true; b.textContent = 'Sending…';
                try {
                  const r = await api('PATCH', '/api/members', { site: SITE, userId: m.user_id });
                  toast(r.sent === 'invite' ? `New invite sent to ${m.email}.` : `Sign-in link sent to ${m.email}.`);
                } catch (err) { toast(err.message, 'error'); }
                b.disabled = false; b.textContent = 'Resend link';
              } }, 'Resend link'),
              m.role !== 'owner' || role === 'admin' ? h('button', { class: 'btn sm danger', type: 'button', onclick: async () => {
                if (!(await dialog({ title: 'Remove access?', body: `${m.email} will no longer be able to edit this site.`, ok: 'Remove', danger: true }))) return;
                try { await api('DELETE', '/api/members', { site: SITE, userId: m.user_id }); load(); } catch (err) { toast(err.message, 'error'); }
              } }, 'Remove') : null) : null));
        }
      } catch (e) { body.replaceChildren(h('div', { class: 'empty' }, e.message)); }
    };
    await load();
  }

  // AI assistant: what it knows and says, and the leads it has collected.
  async function agentPanel(tab = 'settings') {
    const body = panelShell('Assistant');
    S.panel = 'agent';
    const q = `/api/agent?op=${tab}&site=${encodeURIComponent(SITE)}`;
    const tabs = h('div', { class: 'tabs', role: 'tablist' },
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === 'settings'), onclick: () => agentPanel('settings') }, 'Settings'),
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === 'leads'), onclick: () => agentPanel('leads') }, 'Leads'));
    try {
      if (tab === 'leads') {
        const { leads } = await api('GET', q);
        body.replaceChildren(tabs);
        if (!leads.length) { body.append(h('div', { class: 'empty' }, 'No leads yet. When a visitor asks the assistant to pass on their details, they’ll show here and be emailed to you.')); return; }
        for (const l of leads) {
          body.append(h('div', { class: 'item' },
            h('div', { class: 'meta' }, h('span', {}, l.name || 'Visitor'), h('span', {}, fmtDate(l.created_at))),
            l.email ? h('a', { href: `mailto:${l.email}` }, l.email) : null,
            l.phone ? h('a', { href: `tel:${l.phone.replace(/[^\d+]/g, '')}` }, l.phone) : null,
            l.message ? h('div', { class: 'what' }, l.message) : null,
            h('div', { class: 'acts' }, h('button', { class: 'btn sm danger', type: 'button', onclick: async () => {
              if (!(await dialog({ title: 'Delete this lead?', body: 'It will be removed from this list. Emails already sent aren’t affected.', ok: 'Delete', danger: true }))) return;
              try { await api('DELETE', `/api/agent?op=leads&site=${encodeURIComponent(SITE)}`, { id: l.id }); agentPanel('leads'); } catch (err) { toast(err.message, 'error'); }
            } }, 'Delete'))));
        }
        return;
      }
      const { agent, usage } = await api('GET', q);
      const s = agent.settings;
      const field = (label, el, hint) => h('label', {}, label, hint ? h('small', {}, hint) : null, el);
      const inp = (name, val, attrs = {}) => h('input', { name, value: val || '', ...attrs });
      const area = (name, val, rows, attrs = {}) => { const t = h('textarea', { name, rows: String(rows), ...attrs }); t.value = val || ''; return t; };
      const faqBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
      const addFaq = (f = { q: '', a: '' }) => {
        const row = h('fieldset', {}, h('legend', {}, 'Question'),
          inp('q', f.q, { placeholder: 'Question', 'aria-label': 'Question', maxlength: '300' }),
          area('a', f.a, 3, { placeholder: 'Answer', 'aria-label': 'Answer', maxlength: '1500' }),
          h('button', { class: 'btn sm', type: 'button', onclick: () => row.remove() }, 'Remove'));
        faqBox.append(row);
      };
      (s.faqs || []).forEach(addFaq);
      const collectLeads = h('input', { type: 'checkbox', name: 'collect_leads' }); collectLeads.checked = s.collect_leads !== false;
      const pos = h('select', { name: 'position', 'aria-label': 'Button position' }, h('option', { value: 'right' }, 'Bottom right'), h('option', { value: 'left' }, 'Bottom left'));
      pos.value = s.position || 'right';
      const color = inp('color', s.color || '#C4623A', { type: 'color', style: 'height:40px;padding:2px' });
      const saveBtn = h('button', { class: 'btn go', type: 'submit' }, 'Save assistant');
      const form = h('form', { onsubmit: async (ev) => {
        ev.preventDefault();
        const f = ev.currentTarget, v = (n) => f.elements[n]?.value || '';
        const settings = {
          assistant_name: v('assistant_name'), business_name: v('business_name'), greeting: v('greeting'),
          about: v('about'), knowledge: v('knowledge'), instructions: v('instructions'),
          faqs: [...faqBox.querySelectorAll('fieldset')].map((r) => ({ q: r.querySelector('[name=q]').value, a: r.querySelector('[name=a]').value })),
          suggestions: v('suggestions').split('\n').map((x) => x.trim()).filter(Boolean),
          booking_url: v('booking_url'), booking_label: v('booking_label'), contact_phone: v('contact_phone'),
          lead_email: v('lead_email'), collect_leads: collectLeads.checked,
          color: color.value, position: pos.value, launcher_label: v('launcher_label'), privacy_url: v('privacy_url'),
        };
        saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
        try { await api('PATCH', q, { settings }); toast('Saved. The assistant uses it from the next message.'); }
        catch (err) { toast(err.message, 'error'); }
        saveBtn.disabled = false; saveBtn.textContent = 'Save assistant';
      } },
        field('Assistant name', inp('assistant_name', s.assistant_name, { maxlength: '60', placeholder: 'e.g. Sam' })),
        field('Business name', inp('business_name', s.business_name, { maxlength: '120' })),
        field('Greeting', area('greeting', s.greeting, 2, { maxlength: '400' }), 'The first thing visitors see.'),
        field('Suggested questions', area('suggestions', (s.suggestions || []).join('\n'), 3), 'One per line, up to 4. Shown as buttons.'),
        field('About the business', area('about', s.about, 4, { maxlength: '4000' }), 'Who you are, what you do, where you serve.'),
        field('What the assistant should know', area('knowledge', s.knowledge, 10, { maxlength: '20000' }), 'Services, prices, hours, policies, parking. It only answers from what’s written here and on this panel.'),
        h('div', { style: 'font-size:12px;font-weight:600;color:#3C3631' }, 'Common questions'),
        faqBox, h('button', { class: 'btn sm', type: 'button', onclick: () => addFaq() }, '+ Add a question'),
        field('Tone and focus', area('instructions', s.instructions, 3, { maxlength: '2000' }), 'Optional, e.g. “Friendly and brief. Always mention our free consultations.”'),
        h('div', { class: 'two' }, field('Booking link', inp('booking_url', s.booking_url, { type: 'url', placeholder: 'https://' })), field('Button text', inp('booking_label', s.booking_label, { maxlength: '40', placeholder: 'Book now' }))),
        field('Phone to share', inp('contact_phone', s.contact_phone, { maxlength: '40' })),
        h('label', { class: 'check' }, collectLeads, 'Collect visitor contact details for follow-up'),
        field('Send new leads to', inp('lead_email', s.lead_email, { type: 'email', placeholder: 'you@business.com' })),
        h('div', { class: 'two' }, field('Colour', color), field('Position', pos)),
        field('Button text', inp('launcher_label', s.launcher_label, { maxlength: '30', placeholder: 'Ask us' })),
        field('Privacy policy link', inp('privacy_url', s.privacy_url, { type: 'url', placeholder: 'https://' })),
        saveBtn);
      body.replaceChildren(tabs, h('div', { class: 'usage' }, `${usage.messages.toLocaleString()} of ${usage.cap.toLocaleString()} visitor messages this month · AI usage so far $${(usage.cost?.usd ?? 0).toFixed(2)}`), form);
    } catch (e) { body.replaceChildren(tabs, h('div', { class: 'empty' }, e.message)); }
  }

  function showShortcuts() {
    if (shadow.querySelector('.scrim')) return;
    const k = (...keys) => h('span', {}, keys.map((x, i) => [i ? ' ' : null, h('kbd', {}, x)]));
    dialog({
      title: 'Keyboard shortcuts', ok: 'Done', cancel: null,
      build: () => h('div', { class: 'keys' },
        k(MOD, 'S'), 'Publish (opens the review if something needs fixing)',
        k(MOD, 'Z'), 'Undo',
        k(MOD, 'Shift', 'Z'), 'Redo',
        k(MOD, 'B'), 'Bold (formatted text)',
        k(MOD, 'I'), 'Italic (formatted text)',
        k(MOD, 'K'), 'Add or edit a link (formatted text)',
        k(MOD, '\\'), 'Show or hide the tools panel',
        k('Esc'), 'Deselect, or close a panel',
        k('?'), 'This list'),
    });
  }

  // ---------------------------------------------------------------- modes
  function setMode(mode) {
    if (mode === S.mode) return;
    S.mode = mode;
    if (mode === 'preview') { select(null); setEditable(false); hideHover(); }
    else setEditable(true);
    applyLayout(true);
    renderBar();
  }

  async function enterEdit() {
    if (renewSoon()) { location.href = loginUrl(); return; }
    if (S.mode === 'edit') return;
    mountShell();
    clearUi();
    toast('Loading editor…');
    try {
      S.session = await api('GET', `/api/session?site=${encodeURIComponent(SITE)}&path=${encodeURIComponent(location.pathname)}`);
    } catch (e) {
      if (e.status === 401) return signInAgain();
      if (e.status === 403) { toast(e.message, 'error'); renderIdle(); return; }
      if (e.status === 404) { toast('This page isn’t connected to the editor.', 'error'); renderIdle(); return; }
      toast(e.message, 'error'); renderIdle(); return;
    }
    const allowed = S.session.regions ? new Set(S.session.regions.map((r) => (r.global ? 'g:' : 'k:') + r.key)) : null;
    scan(allowed);
    S.base = capture();
    if (DEMO && !demo.published) demo.published = capture();
    histReset();
    S.mode = 'edit';
    setEditable(true);
    applyLayout(true);
    const url = new URL(location.href);
    if (!url.searchParams.has('edit')) { url.searchParams.set('edit', ''); history.replaceState(history.state, '', url); }
    ui.toast?.remove();
    renderBar();
    if (DEMO) toast('Demo: click any outlined area to edit, then Publish. Nothing is saved; reload to start over.', null, { ms: 8000 });
    else if (!S.regions.length) toast('Nothing on this page is set up for editing yet.');
    else await offerDraft();
  }

  async function exitEdit() {
    if (S.regions.some(isDirty)) {
      const ok = await dialog({ title: 'Leave without publishing?', body: 'Visitors won’t see your changes until you publish. They’re kept on this device, so you can pick them up next time you edit this page.', ok: 'Stop editing', cancel: 'Keep editing' });
      if (!ok) return;
      saveDraft();
      // Visitors' view: the page goes back to what's published; the draft brings the edits back next time.
      restore(S.base, { ids: S.regions.filter(isDirty).map(regionId) });
    }
    select(null);
    setEditable(false);
    S.mode = 'idle';
    applyLayout(false);
    const url = new URL(location.href);
    url.searchParams.delete('edit');
    history.replaceState(history.state, '', url);
    renderIdle();
  }

  async function signInAgain() {
    if (S.session && S.mode === 'edit') saveDraft();
    auth.clear();
    const ok = await dialog({ title: 'Please sign in again', body: 'Your session has ended. Any unpublished changes are kept on this device and will be offered back after you sign in.', ok: 'Sign in', cancel: 'Cancel' });
    if (ok) { S.regions.forEach((r) => { r.orig = current(r); }); location.href = loginUrl(); } else { setEditable(false); S.mode = 'off'; applyLayout(false); clearUi(); }
  }

  async function signOut() {
    if (S.regions.some(isDirty)) {
      const ok = await dialog({ title: 'Sign out?', body: 'Your unpublished changes on this device will be deleted.', ok: 'Sign out', danger: true });
      if (!ok) return;
    }
    clearDraft();
    auth.clear();
    S.regions.forEach((r) => { r.orig = current(r); });
    // Also end the sign-in on the CMS, so this device needs a new email link.
    location.replace(`${API}/login.html?signout=1`);
  }

  // ---------------------------------------------------------------- start
  const start = () => {
    mountShell();
    if (START === 'edit') enterEdit();
    else if (auth.get()) { S.mode = 'idle'; renderIdle(); }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
