// ==UserScript==
// @name         Claude Browser Completion Chime
// @namespace    https://github.com/lytken-de/claude-browser-completion-chime
// @version      1.20.1
// @description  Plays an audio notification when Claude.ai finishes generating a response, shows a pulsing red dot on the tab while Claude is working, and shows your usage limits in the chat input.
// @author       lytken-de
// @license      MIT
// @homepageURL  https://github.com/lytken-de/claude-browser-completion-chime
// @supportURL   https://github.com/lytken-de/claude-browser-completion-chime/issues
// @updateURL    https://raw.githubusercontent.com/lytken-de/claude-browser-completion-chime/main/claude-browser-completion-chime.user.js
// @downloadURL  https://raw.githubusercontent.com/lytken-de/claude-browser-completion-chime/main/claude-browser-completion-chime.user.js
// @match        https://claude.ai/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// ==/UserScript==

(function () {
  'use strict';

  // ----- Context feed: listens to the session events Claude Code's page fetches -----
  // Installed at document-start so the page's first requests are seen too. Two sources:
  // the session's own context_usage ({used_tokens, max_tokens} – what the Context pop-up shows), and,
  // between those, the usage block of each reply from Claude (input + cache-read + cache-creation tokens).
  const ctxFeed = { sessions: {}, windows: {}, meta: {} };
  const SESSION_URL = /\/v1\/(?:code\/)?sessions\b/;
  // When an item was made, from the nearest created_at around it: requests arrive in any order, so
  // this orders the session's own items; `at` (arrival) compares them with the pop-up's reading.
  function when(ev, outer) {
    const t = typeof ev.created_at === 'string' ? Date.parse(ev.created_at) : NaN;
    return Number.isFinite(t) ? t : outer;
  }
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  function feedEvent(sid, ev, depth, created) {
    if (!ev || typeof ev !== 'object' || depth > 8) return;
    if (Array.isArray(ev)) { for (const x of ev) feedEvent(sid, x, depth + 1, created); return; }
    if (typeof ev.id === 'string' && ev.id.startsWith('session_')) sid = ev.id; // a session object (also in lists)
    created = when(ev, created);
    // Two shapes: {used_tokens, max_tokens} on the session, {total_tokens, percentage, …} in the events.
    const cu = ev.context_usage || ev.contextUsage;
    if (sid && cu && typeof cu === 'object') {
      const used = num(cu.used_tokens) ?? num(cu.total_tokens) ?? num(cu.totalTokens);
      const pct = num(cu.percentage);
      let max = num(cu.max_tokens) ?? num(cu.maxTokens);
      if (!(max > 0) && pct > 0 && used > 0) max = Math.round(used / pct * 100 / 1000) * 1000; // the limit pct is measured against
      const cur = ctxFeed.meta[sid];
      if (used >= 0 && max > 0 && (!cur || created >= cur.created)) {
        ctxFeed.meta[sid] = { used, max, pct: pct > 0 ? Math.round(pct) : Math.round(used / max * 100), created, at: Date.now() };
      }
    }
    if (ev.modelUsage && typeof ev.modelUsage === 'object') {
      for (const [m, u] of Object.entries(ev.modelUsage)) if (u && u.contextWindow > 0) ctxFeed.windows[m] = u.contextWindow;
    }
    const pl = ev.payload;
    const msg = pl && pl.message;
    // Subagent replies (parent_tool_use_id) have their own, smaller context – skip them.
    if (sid && ev.event_type === 'assistant' && msg && msg.usage && !pl.parent_tool_use_id) {
      const u = msg.usage;
      const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      const cur = ctxFeed.sessions[sid];
      if (tokens > 0 && (!cur || created >= cur.created)) ctxFeed.sessions[sid] = { tokens, model: msg.model || '', created, at: Date.now() };
      return;
    }
    for (const k of Object.keys(ev)) {
      // Message text and tool output can't hold the numbers; skip them so a reply can't be misread.
      if (k === 'content' || k === 'text' || k === 'context_usage' || k === 'contextUsage') continue;
      if (ev[k] && typeof ev[k] === 'object') feedEvent(sid, ev[k], depth + 1, created);
    }
  }
  function feedText(sid, text) {
    try { feedEvent(sid, JSON.parse(text), 0, Date.now()); return; } catch (e) { /* not plain JSON – try stream lines */ }
    for (const line of text.split('\n')) {
      const t = line.replace(/^data:\s*/, '').trim();
      if (t.startsWith('{') || t.startsWith('[')) { try { feedEvent(sid, JSON.parse(t), 0, Date.now()); } catch (e) { /* partial or non-JSON line */ } }
    }
  }
  async function feedStream(sid, body) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const cut = buf.lastIndexOf('\n');
      if (cut >= 0) { feedText(sid, buf.slice(0, cut)); buf = buf.slice(cut + 1); }
    }
    if (buf.trim()) feedText(sid, buf);
  }
  try {
    const pageFetch = window.fetch;
    window.fetch = function (input, init) {
      const p = pageFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (SESSION_URL.test(url)) {
          const sid = (url.match(/session_[\w-]+/) || [])[0] || null; // none for lists of sessions
          p.then((r) => {
            if (!r.ok || !r.body) return;
            const copy = r.clone();
            const type = r.headers.get('content-type') || '';
            if (type.includes('json')) copy.text().then((t) => feedText(sid, t)).catch(() => {}); // page's own request failed – nothing to read
            else feedStream(sid, copy.body).catch(() => {}); // stream closed by the page – expected
          }, () => {}); // the page handles its own fetch errors
        }
      } catch (e) { /* never break the page's fetch */ }
      return p;
    };
  } catch (e) { console.log('[Claude-chime] context feed unavailable:', e); }

  function main() {
  const VERSION = '1.20.1';

  // ---------- Settings ----------
  const CONFIG = {
    SHOW_NOTIFICATION: true,    // browser notification (asks for permission on your first click on the page)
    ONLY_IN_BACKGROUND: false,  // true = only chime/notify when the tab is not focused
    TAB_DOT: 'favicon',         // tab icon while Claude works: 'favicon' (red dot on Claude's icon), 'spinner' (a spinning
                                // ring instead of Claude's icon), 'title' (🔴 in the tab title) or 'off'
    TAB_DOT_ANIMATION: 'pulse', // 'pulse' (spinner turns / the red dot grows and fades), 'blink' (red dot only: 1 s on,
                                // 1 s off) or 'off' (no movement)
    MIN_DURATION_MS: 1500,      // the stop button must have been visible at least this long, otherwise no chime
    DONE_DELAY_MS: 2000,        // the stop button must stay gone this long before it counts as "done"
                                // (if it comes back within this time, it's the same response – no chime)
    VOLUME: 1.0,                // 1.0 = the sound file's own volume, 0.5 = half
    KEEP_AWAKE: false,          // very faint noise while Claude works, so Bluetooth audio doesn't fall asleep
    SILENCE_BEFORE_MS: 0,       // extra silence before the chime
    SHOW_USAGE: true,           // line at the top of the chat input: "5h 8% Reset: 23:40 - W 14% - Ctx 29%"
    USAGE_REFRESH_MS: 120000,   // how often the usage is fetched (also right after each response)
    CACHE_TTL_MIN: 'auto',      // prompt cache lifetime for the Warm/Cold estimate, in minutes.
                                // 'auto' = 60 in Claude Code (claude.ai/code), 5 elsewhere
    ENTER_NEWLINE: false,       // true = Enter makes a new line (like Shift+Enter), Ctrl+Enter (Cmd+Enter on Mac) sends.
                                // false = Claude.ai's normal keys
    DEBUG: false,               // true = log state changes to the console
  };

  // Fallback only: the whole label must BE a stop label. (Message action buttons carry the
  // full message text in their label, e.g. "Show message actions for You said: … stop …",
  // so a loose "contains stop" match would fire while scrolling through old messages.)
  const STOP_PATTERN = /^(stop|stop response|stop generating|interrupt)$/i;
  const log = (...a) => CONFIG.DEBUG && console.log('[Claude-chime]', ...a);

  // ---------- Find the stop button ----------
  function isVisible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function stopButtons() {
    // Reliable match: Claude.ai's own stop button.
    const known = [...document.querySelectorAll('[data-testid="chat-input-stop"]')].filter(isVisible);
    if (known.length) return known;
    // Fallback: anything acting as a button whose label mentions stop/interrupt.
    return [...document.querySelectorAll('button,[role="button"]')].filter((b) => {
      const labels = [b.getAttribute('aria-label'), b.getAttribute('title')].filter(Boolean);
      return labels.some((l) => STOP_PATTERN.test(l.trim())) && isVisible(b);
    });
  }

  // ---------- Audio ----------
  let audioCtx = null;
  function getAudioContext() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }

  // Browsers only allow audio after a click/keypress on the page: unlock it on the first one,
  // and ask for notification permission if needed.
  function onFirstInteraction() {
    getAudioContext().resume();
    if (CONFIG.SHOW_NOTIFICATION && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }
  ['pointerdown', 'keydown'].forEach((t) => window.addEventListener(t, onFirstInteraction, { capture: true }));

  // ---------- Enter = new line, Ctrl+Enter = send ----------
  // The real key press is stopped before Claude.ai sees it, and a made-up one is sent in its
  // place: Shift+Enter for Enter, plain Enter for Ctrl/Cmd+Enter. Claude.ai then does exactly
  // what it does for those keys. If nothing handles the made-up key, the script inserts the
  // new line itself or clicks the send button.
  function sendKey(target, shift) {
    const ev = new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
      shiftKey: shift, bubbles: true, cancelable: true, composed: true,
    });
    return !target.dispatchEvent(ev); // true = someone handled it (called preventDefault)
  }

  function findSendButton(field) {
    const scopes = [field.closest('form, fieldset'), findComposerBox(), document].filter(Boolean);
    for (const scope of scopes) {
      const btn = [...scope.querySelectorAll('button[aria-label], button[data-testid]')].find((b) =>
        /^send/i.test(b.getAttribute('aria-label') || '') || /send/i.test(b.getAttribute('data-testid') || ''));
      if (btn) return btn;
    }
    return null;
  }

  function onEnterKey(e) {
    if (!e.isTrusted || e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.altKey) return;
    const field = e.target instanceof Element && e.target.closest('textarea, [contenteditable="true"], [contenteditable=""]');
    if (!field) return;
    // A suggestion list is open (e.g. / commands or @ mentions): let Enter pick from it.
    if (field.getAttribute('aria-expanded') === 'true' || field.getAttribute('aria-activedescendant')) return;
    const send = e.ctrlKey || e.metaKey;
    if (!send && e.shiftKey) return; // Shift+Enter: already a new line
    e.preventDefault();
    e.stopImmediatePropagation();
    if (send) {
      log('Ctrl+Enter -> send');
      if (!sendKey(field, false)) {
        const btn = findSendButton(field);
        if (btn && !btn.disabled) btn.click();
      }
    } else {
      log('Enter -> new line');
      if (!sendKey(field, true)) {
        document.execCommand(field.tagName === 'TEXTAREA' ? 'insertText' : 'insertLineBreak', false, '\n');
      }
    }
  }
  if (CONFIG.ENTER_NEWLINE) window.addEventListener('keydown', onEnterKey, { capture: true });

  // The chime (announcement-sound.mp3) is embedded, so nothing is fetched from the network.
  // It is decoded once and played directly as a buffer – no oscillator/gain automation,
  // which some anti-fingerprinting tools (e.g. AdGuard) interfere with.
  const CHIME_MP3_BASE64 = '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QZkxzzgvrRTP//+jGZYgmNEBkySGLpjZ9Mzr7Sq/W////Fgky1KAzGZChApeMYQQgGrWpTV5Vq////+Y//PkZIIoPfEAVc7sAB7rchQBlIgBsYgY8MWNQUmmHmwQAmHlAkbmIllmVVu1q1qrj/////+AkYwYvAQMYIQlBgYUSmPAZgJQYEBgUaGiowce5Vq2a2Xa1bKrj///////+Bh4LCpbIQBIsIggNAQyIxICAI6CBwcDQgBCwwHgUAJAP6tXlbX1q3cd/Vx5//////////4GIQQHmLBZCMGCBZIDGHgAVCjEwolFTAwwZBTDgULA5iQWQChggeIAAw8IEYEYiGCMPy/62Xd/9XHmv+tl3/+qAKEC19FsDFDwgFrXgb7OB9vdHAFgZOGCUWS4bKFzJLCbv8NuGPCyYL7C9r/yBENHaQEiJDv/y6ZG5DieI0vf/5RPEyTpSRMjYy///NiikYmpiamSJw2Mv///zY6ks1MTUyRUbGRsdSX/////oompxFSSReWkmis1OEihVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//PkZAAAAAGkAOAAAAAAA0gBwAAATEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
  let chimeBuffer = null;
  let chimeLoading = null;

  function loadChime(ctx) {
    if (chimeBuffer) return Promise.resolve(chimeBuffer);
    if (!chimeLoading) {
      const bin = atob(CHIME_MP3_BASE64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      chimeLoading = ctx.decodeAudioData(bytes.buffer).then((sound) => {
        // New buffer: optional silence first, then the sound scaled to VOLUME.
        const offset = Math.round(sound.sampleRate * CONFIG.SILENCE_BEFORE_MS / 1000);
        const buf = ctx.createBuffer(sound.numberOfChannels, offset + sound.length, sound.sampleRate);
        for (let ch = 0; ch < sound.numberOfChannels; ch++) {
          const src = sound.getChannelData(ch);
          const dst = buf.getChannelData(ch);
          for (let i = 0; i < src.length; i++) dst[offset + i] = src[i] * CONFIG.VOLUME;
        }
        chimeBuffer = buf;
        return buf;
      });
    }
    return chimeLoading;
  }

  // ---------- Keep the audio output awake ----------
  // Bluetooth headphones/speakers sleep when there is no signal and swallow the start
  // of a short sound. With KEEP_AWAKE, a very faint noise (~ -60 dB) plays while Claude works.
  let keepAwakeSource = null;
  function startKeepAwake() {
    if (!CONFIG.KEEP_AWAKE || keepAwakeSource) return;
    try {
      const ctx = getAudioContext();
      ctx.resume();
      const sr = ctx.sampleRate;
      const buf = ctx.createBuffer(1, sr, sr);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.0005;
      keepAwakeSource = ctx.createBufferSource();
      keepAwakeSource.buffer = buf;
      keepAwakeSource.loop = true;
      keepAwakeSource.connect(ctx.destination);
      keepAwakeSource.start();
      log('Keeping audio output awake');
    } catch (e) { console.warn('[Claude-chime] Could not keep audio awake:', e); }
  }
  function stopKeepAwake(afterMs = 0) {
    const s = keepAwakeSource;
    keepAwakeSource = null;
    if (!s) return;
    setTimeout(() => { try { s.stop(); } catch (e) {} log('Stopped keep-awake'); }, afterMs);
  }

  function playChime() {
    const ctx = getAudioContext();
    ctx.resume();
    loadChime(ctx).then((buf) => {
      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.connect(ctx.destination);
      source.start();
      stopKeepAwake(buf.duration * 1000 + 300);
      log('Chime played, audio state:', ctx.state);
    }).catch((e) => console.warn('[Claude-chime] Could not play the chime:', e));
  }

  function showNotification() {
    if (!CONFIG.SHOW_NOTIFICATION || !('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.hasFocus()) return; // no need to notify while you're looking at the tab
    const n = new Notification('Claude is done', {
      body: document.title.replace(TITLE_DOT, '').replace(/\s*[-–|]\s*Claude\s*$/i, '') || 'Your response is ready',
      silent: true,
    });
    n.onclick = () => { window.focus(); n.close(); };
  }

  // ---------- Red dot on the tab while Claude works ----------
  // 'favicon': draws a red dot onto Claude's own tab icon. If that isn't possible
  // (icon can't be loaded, or canvas is blocked by an anti-fingerprinting tool),
  // it falls back to putting 🔴 in front of the tab title.
  const TITLE_DOT = '🔴 ';
  let dotIcons = null;         // { frames, plain } data URLs of the icon with/without dot; false = couldn't make them
  let dotIconLoading = false;
  let dotLink = null;
  let stopDotAnimation = null; // stops the running animation timer
  const PULSE_MS = 1600;       // one pulse (grow + shrink)
  const PULSE_FRAMES = 16;     // pre-drawn icons per pulse; frames[PULSE_FRAMES - 1] is the full dot

  // Timers in a tab you're not looking at are slowed to once per second, which would turn the
  // pulse into a blink. A timer in a worker isn't slowed, so use one if the page allows it.
  function startTicker(ms, fn) {
    try {
      const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), ' + ms + ')'], { type: 'text/javascript' }));
      const w = new Worker(url);
      URL.revokeObjectURL(url);
      let fellBack = false;
      let fallback = null;
      w.onmessage = fn;
      w.onerror = (e) => {  // blocked by the page's security policy: use a normal timer
        e.preventDefault && e.preventDefault();
        if (fellBack) return;
        fellBack = true;
        fallback = setInterval(fn, ms);
      };
      return () => { w.terminate(); if (fallback) clearInterval(fallback); };
    } catch (e) {
      const t = setInterval(fn, ms);
      return () => clearInterval(t);
    }
  }

  const SPIN_MS = 900;          // one full turn of the spinner
  const SPIN_FRAMES = 24;

  // 'spinner': an orange arc turning on a faint grey ring, on a transparent background.
  // Orange and grey both show on light and dark tab bars.
  function buildSpinnerIcon() {
    const draw = (t) => { // t = 0…1 through one turn
      const c = document.createElement('canvas');
      c.width = c.height = 32;
      const g = c.getContext('2d');
      g.lineWidth = 5;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(16, 16, 12, 0, 2 * Math.PI);
      g.strokeStyle = 'rgba(128, 128, 128, 0.4)';
      g.stroke();
      const start = 2 * Math.PI * t - Math.PI / 2;
      g.beginPath();
      g.arc(16, 16, 12, start, start + Math.PI * 0.6);
      g.strokeStyle = '#d97757';
      g.stroke();
      return c.toDataURL('image/png');
    };
    const frames = [];
    for (let k = 0; k < SPIN_FRAMES; k++) frames.push(draw(k / SPIN_FRAMES));
    // Canvas blocked by an anti-fingerprinting tool: every frame comes out the same or empty
    if (new Set(frames).size < 2) return Promise.resolve(null);
    return Promise.resolve({ spinner: true, frames });
  }

  // Which icon to show right now. Based on the clock, so it stays smooth even if ticks are late.
  function currentDotIcon() {
    const mode = CONFIG.TAB_DOT_ANIMATION;
    if (dotIcons.spinner) {
      if (mode === 'off') return dotIcons.frames[0];
      return dotIcons.frames[Math.floor((Date.now() % SPIN_MS) / SPIN_MS * SPIN_FRAMES)];
    }
    const last = dotIcons.frames[PULSE_FRAMES - 1];
    if (mode === 'blink') return (Date.now() % 2000) < 1000 ? last : dotIcons.plain;
    if (mode !== 'pulse') return last;
    // Pulse frames rise and fall: 0 1 2 … N-1 … 2 1
    const step = Math.floor((Date.now() % PULSE_MS) / PULSE_MS * (2 * PULSE_FRAMES - 2));
    return dotIcons.frames[step < PULSE_FRAMES ? step : 2 * PULSE_FRAMES - 2 - step];
  }

  // Claude.ai updates its own tab icons from script and also overwrites any other icon
  // link on the page. So while the dot is shown, Claude.ai's icons are switched off
  // (rel renamed) and our icon is re-asserted whenever it gets overwritten.
  const DISABLED_REL = 'claude-chime-disabled-icon';

  function originalIconLinks() {
    return [...document.querySelectorAll('link[rel~="icon"]')].filter((l) => l !== dotLink);
  }

  function disableOriginalIcons() {
    originalIconLinks().forEach((l) => {
      l.dataset.chimeRel = l.rel;
      l.rel = DISABLED_REL;
    });
  }

  function restoreOriginalIcons() {
    document.querySelectorAll('link[rel="' + DISABLED_REL + '"]').forEach((l) => {
      l.rel = l.dataset.chimeRel || 'icon';
      delete l.dataset.chimeRel;
    });
  }

  function buildDotIcon() {
    return new Promise((resolve) => {
      const icon = originalIconLinks()[0] || document.querySelector('link[rel="' + DISABLED_REL + '"]');
      let img;
      try { img = new Image(); } catch (e) { resolve(null); return; }
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          // level: null = no dot, 0 = smallest/faintest … 1 = full dot
          const draw = (level) => {
            const c = document.createElement('canvas');
            c.width = c.height = 32;
            const g = c.getContext('2d');
            g.drawImage(img, 0, 0, 32, 32);
            if (level !== null) {
              const r = 6 + 2 * level;
              const disc = (radius, color) => {
                g.beginPath();
                g.arc(22, 22, radius, 0, 2 * Math.PI);
                g.fillStyle = color;
                g.fill();
              };
              // Dark edge + white ring, so the dot stands out on Claude's orange icon
              // and on both light and dark tab bars.
              disc(r + 2.5, 'rgba(0, 0, 0, 0.45)');
              disc(r + 1.75, '#ffffff');
              disc(r, 'rgba(230, 0, 0, ' + (0.6 + 0.4 * level).toFixed(3) + ')');
            }
            return c.toDataURL('image/png');
          };
          // The "plain" icon is Claude's icon redrawn as PNG, so the animation only changes the dot.
          const frames = [];
          for (let k = 0; k < PULSE_FRAMES; k++) {
            const t = k / (PULSE_FRAMES - 1);
            frames.push(draw((1 - Math.cos(Math.PI * t)) / 2)); // ease in and out
          }
          resolve({ frames, plain: draw(null) });
        } catch (e) { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = icon ? icon.href : '/favicon.ico';
    });
  }

  // Wrapper: a problem with the tab dot must never stop the chime.
  function setTabDot(on) {
    try { setTabDotInner(on); } catch (e) { console.warn('[Claude-chime] Tab dot failed:', e); }
  }

  function setTabDotInner(on) {
    if (CONFIG.TAB_DOT === 'off') return;

    if (!on) {
      if (stopDotAnimation) { stopDotAnimation(); stopDotAnimation = null; }
      if (dotLink && dotLink.isConnected) {
        dotLink.remove();
        restoreOriginalIcons();
        originalIconLinks().forEach((l) => { const h = l.href; l.href = h; }); // nudge the browser back to the normal icon
        log('Tab dot off');
      }
      if (document.title.startsWith(TITLE_DOT)) document.title = document.title.slice(TITLE_DOT.length);
      return;
    }

    if ((CONFIG.TAB_DOT === 'favicon' || CONFIG.TAB_DOT === 'spinner') && dotIcons !== false) {
      if (!dotIcons) {
        if (!dotIconLoading) {
          dotIconLoading = true;
          (CONFIG.TAB_DOT === 'spinner' ? buildSpinnerIcon() : buildDotIcon()).catch(() => null).then((icons) => {
            dotIcons = icons || false;
            if (!icons) log('Could not draw on the tab icon – using 🔴 in the title instead');
            if (working) setTabDot(true);
          });
        }
        return;
      }
      const anim = CONFIG.TAB_DOT_ANIMATION;
      if (!stopDotAnimation && (anim === 'pulse' || anim === 'blink')) {
        const ms = dotIcons.spinner ? Math.round(SPIN_MS / SPIN_FRAMES)
          : anim === 'pulse' ? Math.round(PULSE_MS / (2 * PULSE_FRAMES - 2)) : 250;
        stopDotAnimation = startTicker(ms, () => { if (working) setTabDot(true); });
      }
      const dotIconUrl = currentDotIcon();
      if (!dotLink) {
        dotLink = document.createElement('link');
        dotLink.id = 'claude-chime-dot';
        dotLink.type = 'image/png';
      }
      if (originalIconLinks().length) disableOriginalIcons();          // Claude.ai's icons off (also new ones)
      if (dotLink.rel !== 'icon') dotLink.rel = 'icon';
      if (dotLink.getAttribute('href') !== dotIconUrl) dotLink.setAttribute('href', dotIconUrl); // undo overwrites
      if (!dotLink.isConnected) {
        document.head.appendChild(dotLink);
        log('Tab dot on');
      }
      return;
    }

    // 'title', or fallback when the icon couldn't be drawn
    if (!document.title.startsWith(TITLE_DOT)) document.title = TITLE_DOT + document.title;
  }

  // ---------- Watch for the stop button ----------
  // The stop button can disappear briefly in the middle of a response (e.g. while the page
  // re-renders). So "done" only counts once it has stayed gone for DONE_DELAY_MS.
  // If Claude stops to ask for your approval (e.g. a tool permission), the button stays
  // gone – and that chimes too, because Claude is waiting for you.
  let working = false;
  let startTime = 0;
  let startPath = location.pathname;
  let goneAt = 0;
  let pendingFinish = null;

  function check() {
    const nowWorking = stopButtons().length > 0;

    if (nowWorking) {
      if (pendingFinish) {
        clearTimeout(pendingFinish);
        pendingFinish = null;
        log('Stop button back after', Date.now() - goneAt, 'ms – same response');
      }
      if (!working) {
        working = true;
        startTime = Date.now();
        startPath = location.pathname;
        log('Claude is working', startPath);
        startKeepAwake();
      }
      markCacheActivity();
      setTabDot(true);
      return;
    }

    if (working && !pendingFinish) {
      goneAt = Date.now();
      log('Stop button gone – waiting', CONFIG.DONE_DELAY_MS, 'ms to be sure');
      pendingFinish = setTimeout(finish, CONFIG.DONE_DELAY_MS);
    }
  }

  function finish() {
    pendingFinish = null;
    if (stopButtons().length > 0) return; // came back at the last moment – keep waiting
    working = false;
    setTabDot(false);
    const duration = goneAt - startTime;
    // If you switched to another chat yourself, that's not "done".
    if (location.pathname !== startPath) { log('Page changed – no chime'); stopKeepAwake(); return; }
    if (duration < CONFIG.MIN_DURATION_MS) { log('Too short –', duration, 'ms'); stopKeepAwake(); return; }
    if (CONFIG.ONLY_IN_BACKGROUND && document.hasFocus()) { log('Tab is focused – no chime'); stopKeepAwake(); return; }

    log('Done after', duration, 'ms');
    markCacheActivity();
    refreshUsage();
    playChime();
    showNotification();
  }

  new MutationObserver(check).observe(document.body, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['aria-label', 'title', 'data-testid', 'style', 'class', 'hidden'],
  });
  setInterval(check, 1000); // safety net in case a change is missed
  new MutationObserver(() => { if (working) setTabDot(true); }).observe(document.head, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'rel'],
  });

  // ---------- Usage line above the chat input ----------
  // Uses the same endpoints as Claude.ai's own usage page (Settings → Usage):
  //   /api/organizations/{org}/usage → { five_hour: { utilization, resets_at }, seven_day: { … } }
  const USAGE_ICON = '<svg width="24" height="24" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="M2.5 11.5a5.5 5.5 0 1 1 11 0"/><path d="M8 11.5l3-4"/><circle cx="8" cy="11.5" r=".9" fill="currentColor" stroke="none"/></svg>';
  const USAGE_CSS = `
    #claude-chime-usage{position:relative;display:flex;align-items:center;gap:10px;margin:0 0 6px;
      min-height:24px;padding:0;box-sizing:border-box;max-width:100%;overflow:hidden;color:inherit;
      font:12px/16px system-ui,-apple-system,"Segoe UI",sans-serif;cursor:pointer;user-select:none;
      font-variant-numeric:tabular-nums;white-space:nowrap}
    #claude-chime-usage .cc-icon{display:flex;opacity:.55;position:absolute;left:var(--cc-icon-left,0);top:50%;transform:translateY(-50%)}
    #claude-chime-usage .cc-seg{display:flex;align-items:center;gap:6px}
    #claude-chime-usage .cc-label{opacity:.55}
    #claude-chime-usage .cc-val{font-weight:600;opacity:.9}
    #claude-chime-usage .cc-sub{opacity:.5}
    #claude-chime-usage .cc-sep{width:1px;height:14px;background:currentColor;opacity:.2}
    #claude-chime-usage .cc-val.warn{color:#d97706;opacity:1}
    #claude-chime-usage .cc-val.alert{color:#e5322d;opacity:1}
    #claude-chime-usage .cc-cache{padding:1px 8px;border-radius:999px;font-weight:600;font-size:11px}
    #claude-chime-usage .cc-cache.warm{color:#e8913a;background:rgba(232,145,58,.14)}
    #claude-chime-usage .cc-cache.cold{color:#5aa9e6;background:rgba(90,169,230,.14)}
    #claude-chime-usage .cc-err{opacity:.6}`;
  let usageBar = null;
  let usageOrgId = null;
  let usageLoading = false;
  let usageFetchedAt = 0;
  let usageData = null;   // last successful /usage response
  let usageError = null;  // last error message, if the last fetch failed
  let usageHtml = '';

  const pad2 = (n) => String(n).padStart(2, '0');
  const hhmm = (d) => pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  const pct = (v) => Math.max(0, Math.round(Number(v) || 0));
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ----- Prompt cache estimate (Warm/Cold) -----
  // There's no API for the cache state, so it is estimated: the cache is warm while less than
  // the cache lifetime (TTL) has passed since Claude last worked in this chat.
  const CACHE_KEY = 'claude-chime-cache';
  function cacheTtlMs() {
    const min = CONFIG.CACHE_TTL_MIN === 'auto' ? (location.pathname.startsWith('/code') ? 60 : 5) : Number(CONFIG.CACHE_TTL_MIN);
    return min * 60000;
  }
  function readCacheTimes() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch (e) { return {}; }
  }
  let lastCacheWrite = 0;
  function markCacheActivity() {
    const now = Date.now();
    if (now - lastCacheWrite < 5000) return; // called every check while working: write at most every 5 s
    lastCacheWrite = now;
    try {
      const times = readCacheTimes();
      times[location.pathname] = now;
      for (const k of Object.keys(times)) if (now - times[k] > 86400000) delete times[k]; // forget after a day
      localStorage.setItem(CACHE_KEY, JSON.stringify(times));
    } catch (e) {}
  }
  function cacheState() {
    if (working) return { warm: true, text: 'Warm', tip: 'Claude is working – the prompt cache is in use' };
    const last = readCacheTimes()[location.pathname];
    if (!last) return null; // no activity seen in this chat – unknown
    const left = cacheTtlMs() - (Date.now() - last);
    const ttlMin = Math.round(cacheTtlMs() / 60000);
    if (left <= 0) return { warm: false, text: 'Cold', tip: `Last activity ${hhmm(new Date(last))} – more than ${ttlMin} min ago, so the prompt cache has probably expired. The next message is processed from scratch.` };
    const m = Math.floor(left / 60000);
    return { warm: true, text: 'Warm ' + (m >= 1 ? m + 'm' : '<1m'), tip: `Last activity ${hhmm(new Date(last))} – the prompt cache (≈${ttlMin} min) is probably still warm for about ${m >= 1 ? m + ' more min' : 'less than a minute'}.` };
  }

  // ----- Context window (read from Claude Code's own Context indicator) -----
  // There's no API for it, so the value is read from the page whenever Claude.ai shows it
  // (the Context pop-up, or an older "Context  29%" row) and remembered per chat, so it stays
  // visible when the pop-up closes.
  const CTX_KEY = 'claude-chime-context';
  const CTX_LIMIT_KEY = 'claude-chime-context-limit';
  const CTX_ROW = /^Context\W*(\d{1,3})\s*%$/i;
  let lastCtxScan = 0;
  function readCtxTimes() {
    try { return JSON.parse(localStorage.getItem(CTX_KEY)) || {}; } catch (e) { return {}; }
  }
  function scanContext() {
    const now = Date.now();
    if (now - lastCtxScan < 1000) return;
    lastCtxScan = now;
    let found = null;
    try {
      // The Context pop-up carries the percentage as an attribute: data-rail-context-pct="32".
      const pctEl = document.querySelector('[data-rail-context-pct]');
      const pct = pctEl ? parseFloat(pctEl.getAttribute('data-rail-context-pct')) : NaN;
      if (Number.isFinite(pct)) found = Math.max(0, Math.min(100, Math.round(pct)));
    } catch (e) { log('Context attribute read failed:', e); }
    try {
      const hits = document.evaluate("//body//*[normalize-space(text())='Context']", document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < hits.snapshotLength && found === null; i++) {
        let el = hits.snapshotItem(i);
        if (el.closest('#claude-chime-usage,[contenteditable],textarea,.prose')) continue; // skip chat messages
        // Walk up to the row that holds both the label and the number – it must contain nothing else,
        // so a chat message that merely mentions "Context 29%" doesn't count.
        for (let up = 0; up < 5 && el && el !== document.body; up++, el = el.parentElement) {
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (t.length > 30) break;
          const m = t.match(CTX_ROW);
          if (m) { found = Math.min(100, Number(m[1])); break; }
        }
      }
    } catch (e) { log('Context scan failed:', e); return; }
    try {
      // "127.2K / 400K": the pop-up measures against this limit (the auto-compact setting), so remember it.
      const sum = document.querySelector('[data-rail-context-summary]');
      const lm = sum && sum.textContent.match(/\/\s*([\d.]+)\s*([KM]?)/i);
      if (lm) {
        const limit = Math.round(parseFloat(lm[1]) * ({ k: 1e3, m: 1e6 }[lm[2].toLowerCase()] || 1));
        if (limit > 0 && String(limit) !== localStorage.getItem(CTX_LIMIT_KEY)) localStorage.setItem(CTX_LIMIT_KEY, String(limit));
      }
    } catch (e) { log('Context limit read failed:', e); }
    if (found === null) return;
    try {
      const all = readCtxTimes();
      const cur = all[location.pathname];
      if (cur && cur.p === found && now - cur.t < 60000) return;
      all[location.pathname] = { p: found, t: now };
      for (const k of Object.keys(all)) if (now - all[k].t > 7 * 86400000) delete all[k]; // forget after a week
      localStorage.setItem(CTX_KEY, JSON.stringify(all));
      log('Context', found + '%');
    } catch (e) {}
  }
  // The newest of: the pop-up's own value, or one worked out from the session events.
  function contextState() {
    const c = readCtxTimes()[location.pathname];
    const popup = c ? { pct: c.p, at: c.t, src: 'popup' } : null;
    const sid = (location.pathname.match(/session_[\w-]+/) || [])[0];
    const meta = sid && ctxFeed.meta[sid];
    const f = sid && ctxFeed.sessions[sid];
    const saved = Number(localStorage.getItem(CTX_LIMIT_KEY)) || 0;
    const fromMeta = meta ? { pct: Math.min(100, meta.pct), at: meta.at, created: meta.created, src: 'session', tokens: meta.used, limit: meta.max, limitFrom: 'session' } : null;
    let fromFeed = null;
    if (f) {
      const limit = (meta && meta.max) || saved || ctxFeed.windows[f.model] || 0;
      if (limit) fromFeed = { pct: Math.min(100, Math.round(f.tokens / limit * 100)), at: f.at, created: f.created, src: 'events', tokens: f.tokens, limit, limitFrom: meta ? 'session' : saved ? 'popup' : 'model' };
    }
    // Session items by when they were made, then the newer of that and the pop-up by when they were seen.
    const fromSession = fromMeta && fromFeed ? (fromFeed.created > fromMeta.created ? fromFeed : fromMeta) : fromMeta || fromFeed;
    if (!fromSession || !popup) return fromSession || popup;
    return popup.at > fromSession.at ? popup : fromSession;
  }

  // ----- Fetching -----
  async function getJson(url) {
    const r = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(url + ' → HTTP ' + r.status);
    return r.json();
  }

  async function findOrgId() {
    if (usageOrgId) return usageOrgId;
    // Claude.ai remembers the active organization in a cookie; use it if present.
    const m = document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/);
    if (m) return (usageOrgId = decodeURIComponent(m[1]));
    const orgs = await getJson('/api/organizations');
    const list = Array.isArray(orgs) ? orgs : [];
    const chatOrg = list.find((o) => (o.capabilities || []).includes('chat')) || list[0];
    usageOrgId = chatOrg && (chatOrg.uuid || chatOrg.id);
    return usageOrgId;
  }

  async function refreshUsage() {
    if (!CONFIG.SHOW_USAGE || usageLoading) return;
    usageLoading = true;
    usageFetchedAt = Date.now();
    try {
      const orgId = await findOrgId();
      if (!orgId) throw new Error('no organization found');
      usageData = await getJson('/api/organizations/' + encodeURIComponent(orgId) + '/usage');
      usageError = null;
      log('Usage', usageData);
    } catch (e) {
      usageOrgId = null; // maybe the organization changed – look it up again next time
      usageError = String(e && e.message || e);
      log('Usage failed:', e);
    } finally {
      usageLoading = false;
      renderUsage();
    }
  }

  // ----- Drawing -----
  function meter(label, p, sub) {
    const cls = p >= 90 ? ' alert' : p >= 75 ? ' warn' : '';
    return `<span class="cc-seg"><span class="cc-label">${label}</span>` +
      `<span class="cc-val${cls}">${p}%</span>${sub ? `<span class="cc-sub">${sub}</span>` : ''}</span>`;
  }

  function renderUsage() {
    if (!usageBar) return;
    const parts = [];
    const tips = [];
    if (usageData) {
      const five = usageData.five_hour || {};
      const week = usageData.seven_day || {};
      const fivePct = pct(five.utilization);
      const weekPct = pct(week.utilization);
      parts.push(meter('5h', fivePct, five.resets_at ? 'Reset: ' + hhmm(new Date(five.resets_at)) : ''));
      parts.push(meter('W', weekPct, ''));
      tips.push('5-hour limit: ' + fivePct + '%' + (five.resets_at ? ', resets ' + new Date(five.resets_at).toLocaleString() : ''));
      tips.push('Weekly limit: ' + weekPct + '%' + (week.resets_at ? ', resets ' + new Date(week.resets_at).toLocaleString() : ''));
      tips.push('Updated ' + hhmm(new Date(usageFetchedAt)) + (usageError ? ' (last refresh failed: ' + usageError + ')' : '') + ' – click to refresh');
    } else if (usageError) {
      parts.push('<span class="cc-err">Usage unavailable</span>');
      tips.push(usageError + ' – click to retry');
    } else {
      parts.push('<span class="cc-err">Usage …</span>');
    }
    const ctx = contextState();
    if (ctx) {
      const k = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : +(n / 1e3).toFixed(1) + 'K');
      // Without your own limit a percentage would be misleading (the model's full window is far larger), so show tokens.
      if (ctx.limitFrom === 'model') parts.push(`<span class="cc-seg"><span class="cc-label">Ctx</span><span class="cc-val">${k(ctx.tokens)}</span></span>`);
      else parts.push(meter('Ctx', ctx.pct, ''));
      const limitText = { session: 'your limit from the session', popup: 'the limit last shown in Claude\'s Context pop-up', model: 'the model\'s full window – your own limit hasn\'t been seen yet, so only tokens are shown until the Context pop-up is opened once' }[ctx.limitFrom];
      tips.push('', ctx.src === 'popup'
        ? `Context window: ${ctx.pct}% used (read from Claude's Context pop-up at ${hhmm(new Date(ctx.at))})`
        : `Context window: ${ctx.pct}% used – ${k(ctx.tokens)} of ${k(ctx.limit)} (${limitText}), ${ctx.src === 'session' ? 'from the session data' : 'worked out from Claude\'s last reply'} at ${hhmm(new Date(ctx.at))}`);
    }
    const cache = cacheState();
    if (cache) {
      parts.push(`<span class="cc-cache ${cache.warm ? 'warm' : 'cold'}">${cache.text}</span>`);
      tips.push('', 'Prompt cache (estimate): ' + cache.tip);
    }
    const html = `<span class="cc-icon">${USAGE_ICON}</span>` + parts.join('<span class="cc-sep"></span>');
    if (html !== usageHtml) { usageBar.innerHTML = html; usageHtml = html; }
    const tip = tips.join('\n');
    if (usageBar.title !== tip) usageBar.title = tip;
  }

  function ensureUsageBar() {
    if (usageBar) return;
    const style = document.createElement('style');
    style.id = 'claude-chime-usage-style';
    style.textContent = USAGE_CSS;
    document.head.appendChild(style);
    usageBar = document.createElement('div');
    usageBar.id = 'claude-chime-usage';
    usageBar.addEventListener('click', refreshUsage);
    renderUsage();
  }

  // The chat input: the visible text field lowest on the page (claude.ai chat, Claude Code, projects …).
  function findEditor() {
    const sel = '[data-testid="chat-input"], div.ProseMirror[contenteditable="true"], ' +
      '[contenteditable="true"][role="textbox"], textarea';
    let best = null;
    let bestBottom = -1;
    document.querySelectorAll(sel).forEach((el) => {
      if (el.closest('#claude-chime-usage')) return;
      const r = el.getBoundingClientRect();
      if (r.width < 150 || r.height === 0 || r.bottom > window.innerHeight + 1) return;
      if (r.bottom > bestBottom) { best = el; bestBottom = r.bottom; }
    });
    return best;
  }

  // The chat input box: the rounded box you SEE around the input. That's the innermost
  // ancestor of the editor that holds the input's buttons and actually draws a frame – a
  // visible border, a shadow, or a background different from what's behind it. (Outer
  // wrappers can also hold buttons, e.g. the model picker row below the box, and start
  // higher up – picking one of those put the line above the box instead of inside it.)
  const isClear = (c) => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
  function bgBehind(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const c = getComputedStyle(p).backgroundColor;
      if (!isClear(c)) return c;
    }
    return 'rgb(255, 255, 255)';
  }
  function drawsFrame(el) {
    const cs = getComputedStyle(el);
    const border = ['Top', 'Right', 'Bottom', 'Left'].some((s) =>
      parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none' &&
      !isClear(cs['border' + s + 'Color']));
    if (border) return true;
    if (cs.boxShadow && cs.boxShadow !== 'none') return true;
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 && !isClear(cs.outlineColor)) return true;
    return !isClear(cs.backgroundColor) && cs.backgroundColor !== bgBehind(el);
  }
  function findComposerBox() {
    const editor = findEditor();
    if (!editor) return null;
    const er = editor.getBoundingClientRect();
    let fallback = null;
    for (let el = editor.parentElement; el && el !== document.body; el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.height > er.height + 300) break; // grown far beyond the input – we've left the box
      if (!el.querySelector('button')) continue;
      if (!fallback) fallback = el;
      if (r.width >= er.width && drawsFrame(el)) return el;
    }
    return fallback || editor.parentElement;
  }

  // The line is a real element inside the input box (its first child), so the browser lays it
  // out with the box: it scrolls, resizes and moves with it, and takes its own room above the
  // text. Claude.ai may re-render the box and drop it – then it's simply put back.
  let usageBox = null;   // the input box
  let usageHost = null;  // the element inside it that holds the line

  // The outermost element from the editor up to the box that stacks its children vertically,
  // so the line gets a row of its own (never squeezed beside the text field in a flex row).
  function findUsageHost(box) {
    const editor = findEditor();
    let host = null;
    for (let el = editor && editor.parentElement; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      const row = (cs.display.includes('flex') && !cs.flexDirection.startsWith('column')) ||
        cs.display.includes('grid') || cs.display.includes('inline');
      if (!row) host = el;
      if (el === box) break;
    }
    return host || box;
  }

  // The icon sits centred over the box's "+" button (its leftmost button), and the numbers
  // ("5h …") start exactly where the typed text starts. If "+" isn't left of the text (e.g.
  // it's below it), the numbers follow right after the icon instead.
  const ICON_W = 24;
  const ICON_GAP = 10;
  function alignUsageBar() {
    const editor = findEditor();
    if (!editor || !usageBar.isConnected) return;
    const ecs = getComputedStyle(editor);
    const textLeft = editor.getBoundingClientRect().left + (parseFloat(ecs.borderLeftWidth) || 0) +
      (parseFloat(ecs.paddingLeft) || 0);
    const barLeft = usageBar.getBoundingClientRect().left; // border-box edge; padding sits inside it
    let plus = null;
    (usageBox || usageHost).querySelectorAll('button').forEach((btn) => {
      if (btn.closest('#claude-chime-usage')) return;
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.width > 64) return;
      // Only a button left of the text, or right under its start, counts as the "+"
      // (never e.g. the send button at the far right).
      if (r.right > textLeft + 2 && Math.abs(r.left - textLeft) > 24) return;
      if (!plus || r.left < plus.left) plus = r;
    });
    let iconLeft = plus ? plus.left + plus.width / 2 - ICON_W / 2 - barLeft : textLeft - barLeft - ICON_W - ICON_GAP;
    iconLeft = Math.max(0, Math.round(iconLeft));
    const pad = Math.round(Math.max(textLeft - barLeft, iconLeft + ICON_W + ICON_GAP)) + 'px';
    if (usageBar.style.paddingLeft !== pad) usageBar.style.paddingLeft = pad;
    const il = iconLeft + 'px';
    if (usageBar.style.getPropertyValue('--cc-icon-left') !== il) usageBar.style.setProperty('--cc-icon-left', il);
  }

  function placeUsageBar() {
    if (!CONFIG.SHOW_USAGE) return;
    try {
      scanContext();
      ensureUsageBar();
      const box = findComposerBox();
      if (box !== usageBox) {
        usageBox = box;
        usageHost = box && findUsageHost(box);
        log('Usage line attached to', usageHost);
      }
      if (!usageHost || !usageHost.isConnected) {
        usageBox = usageHost = null;
        if (usageBar.isConnected) usageBar.remove();
        return;
      }
      if (usageBar.parentElement !== usageHost || usageHost.firstElementChild !== usageBar) {
        usageHost.insertBefore(usageBar, usageHost.firstChild);
      }
      alignUsageBar();
      renderUsage(); // keeps the Warm/Cold countdown current
    } catch (e) { log('Usage line placement failed:', e); }
  }

  if (CONFIG.SHOW_USAGE) {
    placeUsageBar();
    refreshUsage();
    setInterval(placeUsageBar, 500);
    window.addEventListener('resize', () => { if (usageBar) alignUsageBar(); });
    // Put it back right away when Claude.ai re-renders the input (not only on the next tick).
    let placeQueued = false;
    new MutationObserver(() => {
      if (placeQueued || (usageBar && usageBar.isConnected && usageHost && usageHost.firstElementChild === usageBar)) return;
      placeQueued = true;
      requestAnimationFrame(() => { placeQueued = false; placeUsageBar(); });
    }).observe(document.body, { childList: true, subtree: true });
    setInterval(() => { if (!document.hidden) refreshUsage(); }, CONFIG.USAGE_REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - usageFetchedAt > 60000) refreshUsage(); // back on the tab
    });
  }

  // Check the usage line from the console: claudeChimeUsage()
  window.claudeChimeUsage = () => {
    refreshUsage();
    return { version: VERSION, enabled: CONFIG.SHOW_USAGE, inputFound: !!usageBox, input: usageBox, lineIn: usageHost, usage: usageData, error: usageError, context: contextState(), cache: cacheState() };
  };

  // Layout of the chat input, for bug reports: copy(claudeChimeLayout()) and paste it.
  window.claudeChimeLayout = () => {
    const box = findComposerBox();
    if (!box) return 'No chat input found';
    const lines = [];
    const walk = (el, depth) => {
      if (depth > 9 || lines.length > 120) return;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const lay = cs.display + (cs.display.includes('flex') ? ' ' + cs.flexDirection + (cs.flexWrap === 'wrap' ? ' wrap' : '') : '') +
        (cs.display.includes('grid') ? ' cols[' + cs.gridTemplateColumns + '] rows[' + cs.gridTemplateRows + '] areas[' + cs.gridTemplateAreas + ']' : '');
      const label = el.getAttribute('aria-label') || el.getAttribute('data-testid') || '';
      lines.push('  '.repeat(depth) + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
        (label ? ' "' + label + '"' : '') + ' | ' + lay + ' | ' + Math.round(r.left) + ',' + Math.round(r.top) +
        ' ' + Math.round(r.width) + 'x' + Math.round(r.height) +
        (cs.overflow !== 'visible' ? ' overflow:' + cs.overflow : '') + (cs.position !== 'static' ? ' ' + cs.position : '') +
        (cs.gridArea && cs.gridArea !== 'auto' && cs.gridArea !== 'auto / auto / auto / auto' ? ' area:' + cs.gridArea : '') +
        (el.matches('.ProseMirror,textarea,[contenteditable]') ? '  <- text field' : ''));
      if (el.matches('svg,button,.ProseMirror,textarea,#claude-chime-usage')) return;
      for (const c of el.children) walk(c, depth + 1);
    };
    walk(box, 0);
    return 'v' + VERSION + ' ' + location.pathname.split('/')[1] + '\n' + lines.join('\n');
  };

  // Test from the console: claudeChimeTest()
  window.claudeChimeTest = () => { playChime(); return 'Played test chime'; };

  console.log('[Claude-chime] v' + VERSION + ' loaded – test with claudeChimeTest()');
  }
  // The rest needs the page's body; the context feed above is already listening.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main, { once: true });
  else main();
})();
