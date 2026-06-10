/* ============================================================================
   Messenger / Facebook — export a conversation transcript to Markdown
   Version: v3-fast  (2026-06-06)   [SPEED VARIANT — experimental]

   A copy of messenger-dump.js tuned for speed. The collection logic is the same
   (scroll down, order = order of appearance), so completeness should match.
   What was sped up:
     - Instead of a fixed 430 ms pause after each scroll -> ADAPTIVE wait: the
       script polls the DOM every ~55 ms and moves on once content has loaded
       (typically ~190 ms, longer only when loading actually takes time).
     - Larger scroll step: 0.85 of the viewport (vs 0.62), still <= viewport
       height so coverage stays continuous (nothing is skipped).

   COMPARE the message count against the original on the same range. If the fast
   variant misses anything, raise MIN_WAIT/MAX_WAIT or lower STEP_FRAC.

   NOTE ON LANGUAGE: the label patterns (LABEL_HINT / LABEL_RE / ME_RE) match the
   POLISH Messenger UI. Adjust them for another UI language.

   USAGE: same as the original (F12 -> Console -> paste -> START -> END -> Export).
   ========================================================================== */
(() => {
  if (window.__fbDump && window.__fbDump.destroy) window.__fbDump.destroy();

  // ---- config -------------------------------------------------------------
  const SEP = '␟';
  const MAX_STEPS = 6000, STEP_FRAC = 0.85;
  const MIN_WAIT = 80, POLL = 55, MAX_WAIT = 700, STABLE_TICKS = 2; // adaptive wait
  const MY_NAME = 'Me';
  // Polish Messenger accessibility label. Adjust for other UI languages.
  const LABEL_HINT = /wys[łl]ana/i;
  const LABEL_RE = /wys[łl]ana\s+([\s\S]+?)\s+przez\s+(?:u[żz]ytkownika\s+)?([\s\S]+?)(?::\s*([\s\S]*))?$/i;
  const ME_RE = /^(ty|ja|ciebie)\b/i; // author tokens meaning "you" in the Polish UI

  // ---- state --------------------------------------------------------------
  let startContent = null, endContent = null, startRow = null, endRow = null;
  let running = false, stopFlag = false, cont = null;
  const nodes = new Map();        // key -> { isMe, author, time, content }
  const seenContent = new Set();

  // ---- helpers ------------------------------------------------------------
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const stripInvisible = (s) => (s || '').replace(/[​-‍⁠﻿]/g, '');
  const normText = (s) => stripInvisible(s).replace(/\s+/g, ' ').trim();
  const nowStamp = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  function extractText(el) {
    let out = '';
    if (!el) return out;
    el.childNodes.forEach((n) => {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeType === 1) {
        const t = n.tagName;
        if (t === 'IMG') out += (n.getAttribute('alt') || '');
        else if (t === 'BR') out += '\n';
        else out += extractText(n);
      }
    });
    return out;
  }
  function parseLabel(raw) {
    const s = stripInvisible(raw || '');
    if (!LABEL_HINT.test(s)) return null;
    const m = s.match(LABEL_RE);
    if (!m) return null;
    const time = normText(m[1]).replace(/^o\s+/i, ''); // strip leading Polish "o "
    const author = normText(m[2]);
    const content = normText(m[3] || '');
    const isMe = ME_RE.test(author);
    return { isMe, author: isMe ? MY_NAME : author, time, content };
  }
  const keyOf = (p) => (p.isMe ? '1' : '0') + SEP + p.time + SEP + (p.content || '⟨∅⟩');

  function getScrollContainer() {
    if (cont && document.contains(cont)) return cont;
    const root = document.querySelector('[role="main"]') || document.body;
    let best = null, bestScore = -1;
    root.querySelectorAll('*').forEach((el) => {
      const st = getComputedStyle(el);
      if (!/(auto|scroll)/.test(st.overflowY) || el.scrollHeight <= el.clientHeight + 40) return;
      const score = el.querySelectorAll('[dir="auto"]').length;
      if (score > bestScore) { bestScore = score; best = el; }
    });
    cont = best || root;
    return cont;
  }

  // ADAPTIVE wait after a scroll: fast when content is already there;
  // longer (up to MAX_WAIT) while the DOM is still loading.
  const domSignal = (c) => c.querySelectorAll('[dir="auto"]').length;
  async function waitForLoad(c) {
    await sleep(MIN_WAIT);
    let last = domSignal(c), lastH = c.scrollHeight, stable = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < MAX_WAIT) {
      await sleep(POLL);
      const n = domSignal(c), h = c.scrollHeight;
      if (n === last && h === lastH) { if (++stable >= STABLE_TICKS) break; }
      else { stable = 0; last = n; lastH = h; }
    }
  }

  function rawLabels(c) {
    const out = [];
    c.querySelectorAll('[aria-label]').forEach((el) => {
      const a = el.getAttribute('aria-label');
      if (a && LABEL_HINT.test(a) && (a.match(/przez/gi) || []).length === 1) out.push({ el, raw: a });
    });
    c.querySelectorAll('[dir="auto"]').forEach((el) => {
      if (el.querySelector('[dir="auto"]')) return; // deepest only
      const t = el.textContent || '';
      if (LABEL_HINT.test(t) && t.length < 4000) out.push({ el, raw: t });
    });
    return out;
  }

  function visibleItems(c) {
    const items = [], seen = new Set();
    const cr = c.getBoundingClientRect();
    for (const { el, raw } of rawLabels(c)) {
      const p = parseLabel(raw); if (!p) continue;
      const key = keyOf(p);
      if (seen.has(key)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < cr.top - 1 || r.top > cr.bottom + 1) continue; // off-screen
      seen.add(key);
      items.push({ key, p, y: r.top });
    }
    items.sort((a, b) => a.y - b.y);
    return items;
  }
  const visibleHasContent = (c, content) =>
    !!content && visibleItems(c).some((it) => it.p.content === content);

  function findLabelEl(content) {
    if (!content) return null;
    const c = getScrollContainer();
    for (const { el, raw } of rawLabels(c)) {
      const p = parseLabel(raw);
      if (p && p.content === content) return el.closest('[role="row"]') || el;
    }
    return null;
  }

  // ---- collection ---------------------------------------------------------
  async function collect() {
    const c = getScrollContainer();
    nodes.clear(); seenContent.clear();
    const ordered = [], seen = new Set();
    const STEP = () => Math.max(240, c.clientHeight * STEP_FRAC);

    const record = () => {
      for (const { key, p } of visibleItems(c)) {
        if (!nodes.has(key)) { nodes.set(key, p); if (p.content) seenContent.add(p.content); }
        if (!seen.has(key)) { seen.add(key); ordered.push(key); }
      }
    };

    // 1) Move to START.
    let guard = 0, stable = 0;
    if (startContent) {
      while (guard++ < MAX_STEPS && !stopFlag) {
        if (visibleHasContent(c, startContent)) break;
        const before = c.scrollTop;
        c.scrollTop = Math.max(0, before - c.clientHeight * 0.85);
        await waitForLoad(c);
        status(`Looking for START…`);
        if (c.scrollTop === before) { if (++stable > 4) break; } else stable = 0;
      }
      const sEl = findLabelEl(startContent);
      if (sEl) { sEl.scrollIntoView({ block: 'start' }); await waitForLoad(c); }
    } else {
      while (guard++ < MAX_STEPS && !stopFlag) {
        const before = c.scrollTop; c.scrollTop = 0; await waitForLoad(c);
        if (c.scrollTop === before) { if (++stable > 4) break; } else stable = 0;
      }
    }

    // 2) Scroll DOWN until END (or the bottom of the thread).
    guard = 0; stable = 0;
    record();
    while (guard++ < MAX_STEPS && !stopFlag) {
      if (endContent && seenContent.has(endContent)) break;
      const before = c.scrollTop;
      c.scrollTop = before + STEP();
      await waitForLoad(c);
      record();
      status(`Collecting… ${ordered.length} messages`);
      if (c.scrollTop + c.clientHeight >= c.scrollHeight - 4) break;
      if (c.scrollTop === before) { if (++stable > 3) break; } else stable = 0;
    }
    record();
    return ordered;
  }

  // ---- Markdown -----------------------------------------------------------
  function pickOther(order) {
    const cnt = new Map();
    for (const k of order) { const m = nodes.get(k); if (!m.isMe) cnt.set(m.author, (cnt.get(m.author) || 0) + 1); }
    let best = 'Other', n = -1;
    for (const [a, c] of cnt) if (c > n) { n = c; best = a; }
    return best;
  }
  function toMarkdown(order) {
    const other = pickOther(order);
    const L = [];
    L.push(`# Conversation: ${other}`, '', `> Exported: ${nowStamp()} • Messages: ${order.length}`, '', '---', '');
    for (const k of order) {
      const m = nodes.get(k);
      L.push(`**${m.author}**${m.time ? ` _(${m.time})_` : ''}`);
      L.push(m.content || '⟨attachment / no text⟩');
      L.push('');
    }
    return { md: L.join('\n'), other };
  }
  function deliver(md, other) {
    try {
      const safe = (other || 'conversation').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
      const d = new Date(), p = (n) => String(n).padStart(2, '0');
      const fname = `conversation_${safe}_${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}.md`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
      a.download = fname; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (e) { console.warn('Download failed:', e); }
    try { navigator.clipboard.writeText(md); } catch (e) {}
    showResult(md);
  }

  // ---- DIAGNOSTICS --------------------------------------------------------
  function diagnose() {
    const c = getScrollContainer();
    const labels = rawLabels(c);
    const parsed = labels.map((x) => parseLabel(x.raw)).filter(Boolean);
    const sample = parsed.slice(0, 12).map((p, i) =>
      `  ${i+1}. [${p.isMe ? 'ME' : p.author}] (${p.time}) ${(p.content || '⟨∅⟩').slice(0, 60)}`);
    const report =
`=== DIAGNOSTICS v3-fast (paste this to me) ===
URL: ${location.href}
Container: tag=${c.tagName} role=${c.getAttribute('role')} scroll=${c.scrollHeight}/${c.clientHeight}
Raw labels visible: ${labels.length} | parsed: ${parsed.length}
START="${startContent || '(not set)'}"
END="${endContent || '(not set)'}"
Sample (max 12):
${sample.join('\n')}
=== END ===`;
    console.log(report); showResult(report);
    status(`Labels: ${labels.length}, parsed: ${parsed.length}.`);
  }

  // ---- UI -----------------------------------------------------------------
  let panel, statusEl, resultWrap, resultArea, btnGo, btnStop;
  function status(msg) { if (statusEl) statusEl.textContent = msg; }
  function showResult(text) { resultWrap.style.display = 'block'; resultArea.value = text; resultArea.focus(); resultArea.select(); }
  function clearMarks() { if (startRow) startRow.style.outline = ''; if (endRow) endRow.style.outline = ''; }
  function mark(row, label) {
    if (label === 'START') { if (startRow) startRow.style.outline = ''; startRow = row; }
    else { if (endRow) endRow.style.outline = ''; endRow = row; }
    row.style.outline = label === 'START' ? '2px solid #22c55e' : '2px solid #ef4444';
    row.style.outlineOffset = '2px';
  }
  function refreshButtons() { btnGo.disabled = !(startContent && endContent) || running; btnGo.style.opacity = btnGo.disabled ? .5 : 1; }

  function boundaryContent(target) {
    const leaf = target.closest('[dir="auto"]') || target;
    const t = normText(extractText(leaf));
    if (LABEL_HINT.test(t)) { const p = parseLabel(t); if (p) return p.content || t; }
    const row = target.closest('[role="row"]');
    if (row) {
      const lbl = [...row.querySelectorAll('[dir="auto"],[aria-label]')]
        .map((x) => (x.getAttribute && x.getAttribute('aria-label')) ? x.getAttribute('aria-label') : x.textContent)
        .find((x) => LABEL_HINT.test(x || ''));
      if (lbl) { const p = parseLabel(lbl); if (p && p.content) return p.content; }
    }
    return t;
  }
  function arm(which) {
    status(which === 'start' ? 'Click the START message (oldest)…' : 'Click the END message (newest)…');
    const handler = (e) => {
      if (panel.contains(e.target)) return;
      if (!getScrollContainer().contains(e.target)) return;
      const content = boundaryContent(e.target);
      if (!content) { status('Click on message text.'); return; }
      e.preventDefault(); e.stopPropagation();
      document.removeEventListener('click', handler, true);
      const row = e.target.closest('[role="row"]') || e.target;
      if (which === 'start') { startContent = content; mark(row, 'START'); }
      else { endContent = content; mark(row, 'END'); }
      status(`${which === 'start' ? 'START' : 'END'}: "${content.slice(0, 40)}…"`);
      refreshButtons();
    };
    document.addEventListener('click', handler, true);
  }
  async function run() {
    if (!startContent || !endContent) { status('Set START and END first.'); return; }
    running = true; stopFlag = false; refreshButtons(); btnStop.style.display = 'block';
    const t0 = performance.now();
    try {
      let order = await collect();
      const bi = (cnt) => order.findIndex((k) => nodes.get(k).content === cnt);
      let i = bi(startContent), j = bi(endContent);
      if (i === -1) i = 0;
      if (j === -1) j = order.length - 1;
      if (i > j) [i, j] = [j, i];
      order = order.slice(i, j + 1);
      if (!order.length) { status('Nothing collected — click Diagnostics.'); return; }
      const { md, other } = toMarkdown(order);
      deliver(md, other);
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      status(`Done ✓ ${order.length} messages in ${secs}s (.md file + clipboard).`);
    } catch (e) { console.error(e); status('Error: ' + e.message); }
    finally { running = false; stopFlag = false; btnStop.style.display = 'none'; refreshButtons(); }
  }

  // build panel
  panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;background:#111827;color:#e5e7eb;' +
    'font:13px/1.4 system-ui,Segoe UI,Arial;padding:12px;border-radius:10px;width:260px;box-shadow:0 10px 30px rgba(0,0,0,.5);user-select:none';
  panel.innerHTML = '<div style="font-weight:700;margin-bottom:8px">📋 Conversation exporter <span style="opacity:.6;font-weight:400;color:#fbbf24">v3-fast</span></div>';
  const mkBtn = (label, bg) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = `display:block;width:100%;margin:4px 0;padding:7px;border:0;border-radius:7px;cursor:pointer;font:600 13px system-ui;color:#fff;background:${bg}`;
    panel.appendChild(b); return b;
  };
  const btnStart = mkBtn('1) Pick START', '#16a34a');
  const btnEnd   = mkBtn('2) Pick END', '#dc2626');
  btnGo          = mkBtn('▶ Export to .md', '#2563eb');
  btnStop        = mkBtn('■ Stop', '#6b7280'); btnStop.style.display = 'none';
  const btnDiag  = mkBtn('🔍 Diagnostics', '#7c3aed');
  const btnClose = mkBtn('✕ Close panel', '#374151');

  statusEl = document.createElement('div');
  statusEl.style.cssText = 'margin-top:8px;padding:6px;background:#1f2937;border-radius:6px;min-height:34px;font-size:12px';
  statusEl.textContent = 'FAST variant. Set START and END, then “Export”.';
  panel.appendChild(statusEl);

  resultWrap = document.createElement('div'); resultWrap.style.cssText = 'margin-top:8px;display:none';
  resultArea = document.createElement('textarea');
  resultArea.style.cssText = 'width:100%;height:120px;font:11px monospace;background:#0b1220;color:#cbd5e1;border:1px solid #334155;border-radius:6px';
  resultWrap.appendChild(resultArea); panel.appendChild(resultWrap);

  btnStart.onclick = () => arm('start');
  btnEnd.onclick = () => arm('end');
  btnGo.onclick = run;
  btnStop.onclick = () => { stopFlag = true; status('Stopping…'); };
  btnDiag.onclick = diagnose;
  btnClose.onclick = () => { if (window.__fbDump) window.__fbDump.destroy(); };

  document.body.appendChild(panel);
  refreshButtons();

  window.__fbDump = {
    v: 'v3-fast',
    destroy: () => { try { clearMarks(); panel.remove(); } catch (e) {} delete window.__fbDump; },
    toggle: () => { panel.style.display = panel.style.display === 'none' ? 'block' : 'none'; },
    diagnose, run,
  };
  console.log('%cConversation exporter v3-fast loaded.', 'color:#fbbf24;font-weight:700');
})();
