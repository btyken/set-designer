// Quality Check, the third view of the Shoot Dashboard. The funnel:
// pre-shoot (moodboard, set design) → shoot → Quality Check → Reel Builder.
// Clips come from the B-Roll Tracker's RAW REVIEW tab (every video in each shoot's RAW folder) and
// from the Reel Builder's QC folder. This page talks to the Reel Builder's web app, which lists
// them, sends them for playback, and hands a passed clip to INBOX.
import { $, h } from '../shared/dom.js';

const API = () => window.SD_CONFIG?.api || '';
const CODE_KEY = 'sd-qc-code';
export const FAIL_REASONS = ['Out of focus', 'Too dark or too bright', 'Shaky', 'Label not readable', 'Wrong product', 'Bad framing', 'Sound problem'];
/**
 * Product codes for the name maker before the list has loaded (November 2026). The Reel Builder's PRODUCTS tab is the
 * source of truth: once signed in, its active products are used.
 */
export const PRODUCT_CODES = ['IG', 'OM', 'SS', 'DR', 'BL', 'AIOG', 'PD', 'BT', 'DGD', 'SCT', 'SCS', 'BSS', 'ECS', '4EGS', 'TIG', 'TOM', 'BLANK'];

/**
 * The file name the Reel Builder expects: TYPE_SHOOTER_PRODUCT_DATE_VERSION. No reel part since 11 Dec 2026 (Ken:
 * clips go in product folders and the checker decides the product); an older name with a part still works.
 */
export function clipName({ type = 'BRS', shooter = '', product = '', part = '', date = new Date(), version = 1 }) {
  const letters = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const d = date instanceof Date ? date : new Date(date);
  const mmddyy = [d.getMonth() + 1, d.getDate(), d.getFullYear() % 100].map((n) => String(n).padStart(2, '0')).join('');
  return [letters(type) || 'BRS', letters(shooter) || 'NAME', letters(product), letters(part), mmddyy, `V${Math.max(1, Number(version) || 1)}`].filter(Boolean).join('_');
}
/** The clip `step` places along the waiting list (−1 back, +1 next), or null at either end. */
export function neighbour(clips, clip, step) {
  const i = clips.indexOf(clip);
  return i < 0 ? null : clips[i + step] || null;
}
/** What a key press does in the clip viewer: 'prev', 'next', 'close' or null. Typing in a box is left alone. */
export function viewerKey(e) {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return null;
  return { ArrowLeft: 'prev', ArrowRight: 'next', Escape: 'close' }[e.key] || null;
}
/**
 * The waiting clips in checking order: clips held at the INBOX gate first, then one group per shoot,
 * newest shoot first. Each group: { key, title, sub, clips }.
 */
export function groupClips(clips) {
  const groups = new Map();
  for (const c of clips) {
    const key = c.shoot || '';
    if (!groups.has(key)) {
      groups.set(key, key
        ? { key, title: key, sub: [c.member, c.productName || c.product, c.shotOn].filter(Boolean).join(' · '), day: c.shotOn || '', clips: [] }
        : { key, title: 'Not from a shoot', sub: 'Dropped into INBOX or the QC folder', day: '9999', clips: [] });
    }
    groups.get(key).clips.push(c);
  }
  return [...groups.values()].sort((a, b) => (a.day === b.day ? a.title.localeCompare(b.title) : a.day < b.day ? 1 : -1));
}

/**
 * The products to pick from, in two rows: the featured ones (SETTINGS "QC product choices": this December TIGHB, IGC,
 * DRB) and the rest. With none featured, everything is in the first row.
 */
export function productRows(choices) {
  const top = choices.filter((p) => p.featured);
  return top.length ? { top, rest: choices.filter((p) => !p.featured) } : { top: choices, rest: [] };
}
/** A new product's code from its name: the first letter of each word (Holiday Glow Set → HGS), 2 to 8 characters. */
export function codeFromName(name) {
  const words = String(name).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const code = words.length > 1 ? words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('') : (words[0] || '').slice(0, 4);
  return code.slice(0, 8);
}

export const sizeText = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

const PRODUCT_KEY = 'sd-qc-product';
const open = new Set(); // groups the checker has opened; the first group opens by itself
const state = { lastProduct: '', productChoices: [], code: '', name: '', clips: [], done: [], thumbs: {}, failedFolderSet: true, trackerUrl: '', trackerLinked: true, more: false, loading: false, error: '', open: null };
/** Called with the tracker sheet's link once it is known, so the dashboard can show Open tracker. */
let onTracker = () => {};
export const setTrackerListener = (fn) => { onTracker = fn; };

async function call(action, body = {}) {
  if (!API()) throw new Error('Quality Check is not connected on this copy of the site yet.');
  // text/plain keeps the browser from sending a preflight the web app cannot answer
  const res = await fetch(API(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, code: state.code, ...body }) });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

// ---------- Clip name maker ----------

function nameMaker() {
  let shooter = '';
  try { shooter = localStorage.getItem('sd-shooter') || ''; } catch { /* typed again */ }
  const codes = state.productChoices.length ? state.productChoices.map((p) => p.code) : PRODUCT_CODES;
  const form = { shooter, product: codes[0], version: 1 };
  const out = h('code', { class: 'namebox' });
  const update = () => { out.textContent = `${clipName(form)}.mp4`; };
  const pick = (label, key, options) => h('label', {}, label, h('select', { onchange: (e) => { form[key] = e.target.value; update(); } },
    options.map((o) => h('option', { value: o, selected: form[key] === o }, o))));
  update();
  return h('details', { class: 'how qc-how' },
    h('summary', {}, 'How to name and hand over clips'),
    h('p', { class: 'help' }, 'Put the clips in the shoot’s RAW folder (the RAW Folder Link in SHOOT PLAN). The tracker picks them up within about an hour and they appear here. Any name works: the checker picks the product when passing, and the clip is named for it. Naming it like this saves a step:'),
    h('div', { class: 'namer' },
      h('label', {}, 'Your name', h('input', { type: 'text', value: form.shooter, placeholder: 'MAYE', autocapitalize: 'characters', oninput: (e) => { form.shooter = e.target.value; try { localStorage.setItem('sd-shooter', form.shooter); } catch { /* not remembered */ } update(); } })),
      pick('Product', 'product', codes),
      h('label', {}, 'Version', h('input', { type: 'number', min: 1, value: 1, inputMode: 'numeric', oninput: (e) => { form.version = e.target.value; update(); } }))),
    out,
    h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
      try { await navigator.clipboard.writeText(out.textContent); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Press and hold the name to copy'; }
      setTimeout(() => { e.target.textContent = 'Copy name'; }, 1800);
    } }, 'Copy name'));
}

// ---------- Quality Check stage ----------

export async function renderQc() {
  const root = $('qcView');
  const head = [h('h2', { class: 'sub-head' }, 'Quality check ', h('small', {}, 'watch each clip, then pass or fail it'))];
  if (!state.code) {
    let saved = '';
    try { saved = localStorage.getItem(CODE_KEY) || ''; } catch { /* ask */ }
    if (saved && !state.error) { state.code = saved; return signIn(); }
    root.replaceChildren(...head,
      h('p', { class: 'help' }, 'Play back each clip from the shoot. Passed clips go to the Reel Builder to be given out. Failed clips are kept away from the participants.'),
      h('form', { class: 'qc-sign', onsubmit: (e) => { e.preventDefault(); state.code = e.target.elements.code.value.trim(); state.error = ''; signIn(); } },
        h('label', {}, 'Your Reel Builder code', h('input', { name: 'code', type: 'text', required: true, autocapitalize: 'characters', autocomplete: 'off', placeholder: 'NAME-XXXX' })),
        state.error && h('p', { class: 'error', role: 'alert' }, state.error),
        h('button', { class: 'btn primary' }, 'Open Quality Check'),
        h('p', { class: 'help' }, 'Only codes with Quality Check switched on can open this. Ask Ken to switch yours on.')));
    return;
  }
  const waiting = state.clips.length;
  root.replaceChildren(...[...head,
    h('div', { class: 'qc-top' },
      h('p', { class: 'qc-count' }, state.loading ? 'Loading clips…' : waiting ? `${waiting}${state.more ? '+' : ''} clip${waiting === 1 ? '' : 's'} waiting.` : 'Nothing is waiting. Every uploaded clip has been checked.'),
      h('button', { class: 'btn small', type: 'button', onclick: load }, 'Refresh'),
      state.trackerUrl && h('a', { class: 'btn small', href: state.trackerUrl, target: '_blank', rel: 'noopener' }, 'Open tracker'),
      h('button', { class: 'btn small', type: 'button', onclick: signOut }, `Not ${state.name}?`)),
    state.error && h('p', { class: 'error', role: 'alert' }, state.error),
    !state.trackerLinked && !state.loading && h('p', { class: 'note warn' }, 'The B-Roll Tracker could not be read, so only clips in the QC folder are listed. The Reel Builder’s account needs view access to the tracker sheet.'),
    !state.failedFolderSet && h('p', { class: 'note warn' }, 'The Drive folder for failed clips has not been set yet. Until it is, failed clips wait in ASSET DISTRIBUTION › QC FAILED on the main Drive.'),
    ...groupClips(state.clips).map((g) => h('details', { class: 'qc-group', open: open.has(g.key), ontoggle: (e) => {
      if (e.target.open) { open.add(g.key); loadThumbs(g.clips); } else open.delete(g.key);
    } },
      h('summary', {}, h('strong', {}, g.title), h('span', {}, g.sub), h('b', {}, String(g.clips.length))),
      h('div', { class: 'qc-list' }, g.clips.map((c) => h('button', { class: 'qc-clip', type: 'button', onclick: () => openClip(c) },
        h('span', { class: 'qc-thumb' }, state.thumbs[c.id] ? h('img', { src: state.thumbs[c.id], alt: '' }) : h('i', {}, '▶')),
        h('strong', {}, c.name),
        h('span', {}, [c.product ? `→ ${c.product}` : 'pick the product when passing', c.size ? sizeText(c.size) : ''].filter(Boolean).join(' · '))))))),
    nameMaker(),
    state.done.length > 0 && h('h3', {}, 'Just checked'),
    h('ul', { class: 'list qc-done' }, state.done.map((d) => h('li', {},
      h('span', { class: 'num ' + (d.decision === 'PASSED' ? 'pass' : 'fail') }, d.decision === 'PASSED' ? '✓' : '✕'),
      h('strong', {}, d.name),
      h('div', { class: 'spec' }, `${d.decision}${d.reason ? ` · ${d.reason}` : ''} · ${d.by}`)))),
  ].filter(Boolean));
}

async function signIn() {
  try {
    const hi = await call('hello');
    if (!hi.qc) throw new Error('Quality Check isn’t switched on for your code. Ask Ken to switch it on.');
    state.name = hi.name;
    try { localStorage.setItem(CODE_KEY, state.code); } catch { /* asked again next time */ }
    await load();
  } catch (err) {
    state.code = '';
    state.error = err.message;
    try { localStorage.removeItem(CODE_KEY); } catch { /* nothing saved */ }
    renderQc();
  }
}
function signOut() {
  try { localStorage.removeItem(CODE_KEY); } catch { /* nothing saved */ }
  Object.assign(state, { code: '', name: '', clips: [], done: [], error: '' });
  renderQc();
}

async function load() {
  state.loading = true;
  state.error = '';
  renderQc();
  try {
    const res = await call('qcList');
    // kept in checking order, so "next clip" after a decision stays inside the same shoot
    res.clips = groupClips(res.clips).flatMap((g) => g.clips);
    Object.assign(state, { clips: res.clips, productChoices: res.productChoices || [], done: res.done || [], more: !!res.more, failedFolderSet: res.failedFolderSet !== false, trackerUrl: res.trackerUrl || '', trackerLinked: res.trackerLinked !== false });
    if (state.trackerUrl) onTracker(state.trackerUrl);
  } catch (err) {
    state.error = err.message;
  }
  state.loading = false;
  // the newest shoot starts open; the others open when tapped
  const groups = groupClips(state.clips);
  for (const key of [...open]) if (!groups.some((g) => g.key === key)) open.delete(key);
  if (!open.size && groups.length) open.add(groups[0].key);
  renderQc();
  loadThumbs();
}
function rememberProduct(p) {
  state.lastProduct = p;
  try { localStorage.setItem(PRODUCT_KEY, p); } catch { /* remembered for this visit only */ }
}
try { state.lastProduct = localStorage.getItem(PRODUCT_KEY) || ''; } catch { /* nothing remembered */ }

/** Small pictures for one group's clips (the open groups by default), a dozen at a time. */
async function loadThumbs(list) {
  list ||= groupClips(state.clips).filter((g) => open.has(g.key)).flatMap((g) => g.clips);
  const todo = list.map((c) => c.id).filter((id) => !(id in state.thumbs));
  for (let i = 0; i < todo.length; i += 12) {
    try {
      Object.assign(state.thumbs, (await call('qcThumbs', { ids: todo.slice(i, i + 12) })).thumbs);
      if (!state.open) renderQc();
    } catch { return; }
  }
}

/** Fetches a clip in pieces, three at a time, and reports progress from 0 to 1. */
async function fetchClip(clip, onProgress, signal) {
  const first = await call('qcClip', { id: clip.id, start: 0 });
  const bytes = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const parts = new Map([[0, bytes(first.data)]]);
  const step = parts.get(0).length;
  let got = step;
  onProgress(got / first.size);
  const starts = [];
  for (let at = step; step > 0 && at < first.size; at += step) starts.push(at);
  let next = 0;
  const worker = async () => {
    while (next < starts.length) {
      if (signal.aborted) throw new Error('stopped');
      const at = starts[next++];
      const piece = bytes((await call('qcClip', { id: clip.id, start: at })).data);
      parts.set(at, piece);
      got += piece.length;
      onProgress(got / first.size);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  // Chrome will not play a blob labelled QuickTime, though it plays the same video labelled MP4.
  const type = /quicktime/.test(first.type || '') || !first.type ? 'video/mp4' : first.type;
  return new Blob([...parts.keys()].sort((a, b) => a - b).map((k) => parts.get(k)), { type });
}

function openClip(clip) {
  const stop = new AbortController();
  let url = '';
  let reason = '';
  let busy = false;
  const stage = h('div', { class: 'qc-stage' });
  const msg = h('p', { class: 'error', role: 'alert' });
  const reasons = h('div', { class: 'qc-reasons', hidden: true });
  const other = h('input', { type: 'text', placeholder: 'Or say what is wrong', maxLength: 200, oninput: (e) => { reason = e.target.value.trim(); paint(); } });
  const failGo = h('button', { class: 'btn primary', type: 'button', disabled: true, onclick: () => decide('FAILED') }, 'Mark FAILED');
  const paint = () => {
    for (const b of reasons.querySelectorAll('.chipbtn')) b.setAttribute('aria-pressed', String(b.textContent === reason));
    failGo.disabled = !reason || busy;
  };
  reasons.append(h('p', { class: 'help' }, 'Why did it fail? The shooter sees this.'),
    h('div', { class: 'chiprow' }, FAIL_REASONS.map((r) => h('button', { class: 'chipbtn', type: 'button', 'aria-pressed': 'false', onclick: () => { reason = r; other.value = ''; paint(); } }, r))),
    other, failGo);
  // The checker decides the product, and so the folder every member gets the clip in (Ken, 11 Dec 2026). The clip's
  // name or shoot suggests one; for a shoot of several products the last one picked is offered.
  let product = '';
  const known = (code) => state.productChoices.some((p) => p.code === code);
  const quick = clip.product || (known(state.lastProduct) ? state.lastProduct : '');
  const chip = (p) => h('button', { class: 'chipbtn', type: 'button', title: p.name, 'aria-pressed': String(p.code === quick), onclick: () => { product = p.code; rememberProduct(p.code); decide('PASSED'); } }, `${p.code} · ${p.name}`);
  const rows = productRows(state.productChoices);
  const newMsg = h('p', { class: 'error', role: 'alert' });
  const newForm = h('form', { class: 'qc-new', hidden: true, onsubmit: async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    newMsg.textContent = '';
    f.add.disabled = true;
    try {
      const res = await call('qcAddProduct', { name: f.pname.value, productCode: f.pcode.value, hashtags: f.tags.value });
      state.productChoices.push({ code: res.product.code, name: res.product.name });
      product = res.product.code;
      rememberProduct(product);
      decide('PASSED');
    } catch (err) {
      newMsg.textContent = err.message;
      f.add.disabled = false;
    }
  } },
    h('p', { class: 'help' }, 'A product not on the list yet. It is added for everyone: a folder in every member’s clips, and it can be picked in the Reel Builder.'),
    h('label', {}, 'Product name', h('input', { name: 'pname', type: 'text', required: true, maxLength: 60, placeholder: 'Holiday Glow Set', oninput: (e) => {
      const code = e.target.form.elements.pcode;
      if (!code.dataset.typed) code.value = codeFromName(e.target.value);
    } })),
    h('label', {}, 'Code', h('input', { name: 'pcode', type: 'text', required: true, maxLength: 8, pattern: '[A-Za-z0-9]{2,8}', autocapitalize: 'characters', placeholder: 'HGS', oninput: (e) => { e.target.dataset.typed = '1'; } })),
    h('label', {}, 'Hashtags', h('input', { name: 'tags', type: 'text', maxLength: 200, placeholder: '#BTYAdvance #HolidayGlow #skincarePH' })),
    newMsg,
    h('button', { class: 'btn primary', name: 'add' }, 'Add product and pass'));
  const products = h('div', { class: 'qc-reasons', hidden: true },
    h('p', { class: 'help' }, 'Which product is in this clip? It goes in that folder for every member.'),
    h('div', { class: 'chiprow' }, rows.top.map(chip)),
    rows.rest.length > 0 && h('details', { class: 'qc-more' }, h('summary', {}, 'Other products'), h('div', { class: 'chiprow' }, rows.rest.map(chip))),
    h('button', { class: 'btn small', type: 'button', onclick: () => { newForm.hidden = false; newForm.elements.pname.focus(); } }, '+ New product'),
    newForm);
  const show = (step) => {
    for (const el of [reasons, products]) el.hidden = el !== step;
    step.scrollIntoView({ block: 'nearest' });
  };
  const passBtn = h('button', { class: 'btn pass', type: 'button', onclick: () => {
    if (!quick) return show(products);
    product = quick;
    rememberProduct(quick);
    decide('PASSED');
  } }, quick ? `✓ PASSED · ${quick}` : '✓ PASSED');
  const otherProduct = h('button', { class: 'btn small qc-other', type: 'button', onclick: () => show(products) }, quick ? `Not ${quick}? Pick another product` : 'Pick the product');
  const failBtn = h('button', { class: 'btn fail', type: 'button', onclick: () => show(reasons) }, '✕ FAILED');
  const prev = neighbour(state.clips, clip, -1);
  const next = neighbour(state.clips, clip, +1);
  const go = (to) => {
    if (!to || busy) return;
    close();
    openClip(to);
  };
  const onKey = (e) => {
    const k = viewerKey(e);
    if (!k) return;
    e.preventDefault();
    if (k === 'close') close();
    else go(k === 'prev' ? prev : next);
  };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    stop.abort();
    if (url) URL.revokeObjectURL(url);
    box.remove();
    document.documentElement.classList.remove('locked');
    state.open = null;
    renderQc();
  };
  async function decide(decision) {
    if (busy) return;
    busy = true;
    passBtn.disabled = failBtn.disabled = failGo.disabled = true;
    msg.textContent = '';
    try {
      await call('qcDecide', { id: clip.id, decision, reason: decision === 'FAILED' ? reason : '', ...(decision === 'PASSED' && product ? { product } : {}) });
      const i = state.clips.indexOf(clip);
      state.clips = state.clips.filter((c) => c !== clip);
      state.done.unshift({ name: clip.name, decision, reason: decision === 'FAILED' ? reason : '', by: state.name });
      const following = state.clips[Math.min(i, state.clips.length - 1)];
      close();
      if (following) openClip(following); // straight on to the next clip
    } catch (err) {
      msg.textContent = err.message;
      busy = false;
      passBtn.disabled = failBtn.disabled = false;
      paint();
    }
  }
  const box = h('div', { class: 'overlay qc-player', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Check ${clip.name}` },
    h('div', { class: 'measure-top' },
      h('button', { class: 'btn small', type: 'button', onclick: close }, 'Close'),
      h('span', { class: 'qc-name' }, clip.name),
      h('div', { class: 'qc-nav' },
        h('button', { class: 'btn small', type: 'button', disabled: !prev, onclick: () => go(prev), 'aria-label': 'Previous clip', title: 'Previous clip (←)' }, '‹ Back'),
        h('span', { class: 'qc-pos' }, `${state.clips.indexOf(clip) + 1} of ${state.clips.length}${state.more ? '+' : ''}`),
        h('button', { class: 'btn small', type: 'button', disabled: !next, onclick: () => go(next), 'aria-label': 'Next clip', title: 'Next clip (→)' }, 'Next ›')),
      h('a', { class: 'btn small', href: `https://drive.google.com/file/d/${encodeURIComponent(clip.id)}/view`, target: '_blank', rel: 'noopener' }, 'Open in Drive')),
    stage,
    h('div', { class: 'qc-actions' },
      h('p', { class: 'spec' }, [clip.shoot, clip.product || clip.productName, (clip.member || clip.shotBy) && `shot by ${clip.member || clip.shotBy}`, clip.shotOn, clip.size ? sizeText(clip.size) : ''].filter(Boolean).join(' · ')),
      msg,
      h('div', { class: 'qc-buttons' }, failBtn, passBtn),
      otherProduct,
      products,
      reasons));
  document.body.append(box);
  document.addEventListener('keydown', onKey);
  document.documentElement.classList.add('locked');
  state.open = clip;

  // Drive's own player starts at once (Drive has already prepared the video), so it is the default.
  // "Play original file" fetches the exact file instead: slower, but it is what the participants get.
  const playOriginal = () => {
    stage.replaceChildren(h('p', { class: 'qc-wait' }, 'Getting the original file… 0%'));
    fetchClip(clip, (p) => { stage.firstChild.textContent = `Getting the original file… ${Math.round(p * 100)}%`; }, stop.signal).then((blob) => {
      if (stop.signal.aborted) return;
      url = URL.createObjectURL(blob);
      const video = h('video', { src: url, controls: true, playsInline: true, autoplay: true, loop: true, muted: false });
      video.addEventListener('error', () => {
        stage.replaceChildren(h('p', { class: 'qc-wait' }, 'This browser cannot play this file here. Tap Open in Drive to watch it, then come back to mark it.'));
      });
      stage.replaceChildren(video);
      video.play().catch(() => { /* autoplay blocked: the controls are there */ });
    }).catch((err) => {
      if (!stop.signal.aborted) stage.replaceChildren(h('p', { class: 'qc-wait' }, `${err.message} Tap Open in Drive to watch it there.`));
    });
  };
  stage.replaceChildren(
    h('iframe', { class: 'qc-frame', src: `https://drive.google.com/file/d/${encodeURIComponent(clip.id)}/preview`, allow: 'autoplay; fullscreen', title: clip.name }),
    h('button', { class: 'btn small qc-orig', type: 'button', onclick: playOriginal }, 'Not playing? Play original file'));
}
