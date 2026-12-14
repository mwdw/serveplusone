/**
 * Hover previews, in the spirit of gwern.net's pop-ups.
 *
 * Hover a link in the writing and a small window opens with a preview of what
 * it points to: one of our posts (chart, opening lines, topics), a topic (its
 * posts), a Wikipedia article, an X post, or any other page. Links inside a
 * preview open their own preview on top: a rally of pop-ups. Move away and they
 * close; pin one (the ball button, or drag its title bar) and it stays put.
 *
 * Only on devices with a real pointer; on phones links simply open.
 */

type LinkMeta = {
  url: string;
  kind: 'wiki' | 'x' | 'web';
  site: string;
  title?: string;
  sub?: string;
  text?: string;
  html?: string;
  image?: string;
  icon?: string;
  date?: string;
};
type PostMeta = {
  title: string;
  date: string;
  iso: string;
  kind: string[];
  lead: string;
  img?: { src: string; w: number; h: number; alt: string };
  tags: { name: string; slug: string }[];
  /** Our other posts that link here */
  back?: string[];
};
type Index = { posts: Record<string, PostMeta>; topics: Record<string, { name: string; posts: string[] }>; links: Record<string, LinkMeta> };
type Target = { type: 'post' | 'topic' | 'link'; key: string };
type Pop = { el: HTMLElement; link: HTMLAnchorElement | null; key: string; parent: Pop | null; depth: number; pinned: boolean; closeT?: number; dying?: boolean };

const OPEN_DELAY = 380;
const OPEN_DELAY_WARM = 140; // once a preview is open, the next comes quicker
const CLOSE_DELAY = 320;
const GAP = 8;
const SITE_HOSTS = new Set([location.host, 'serveplusone.co', 'www.serveplusone.co']);

let index: Promise<Index> | null = null;
const load = () =>
  (index ??= fetch('/previews.json')
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .catch(() => ({ posts: {}, topics: {}, links: {} }) as Index));

const pops: Pop[] = [];
const byEl = new WeakMap<Element, Pop>();
const byLink = new Map<HTMLAnchorElement, Pop>();
let pending: { a: HTMLAnchorElement; t: number } | null = null;
let lastPointer = { x: 0, y: 0 };
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/* ── What a link points at ─────────────────────────────────────────── */

function targetOf(a: HTMLAnchorElement): Target | null {
  if (!a.href || a.hasAttribute('download') || a.dataset.pop === 'off') return null;
  if (a.closest('.site-header, .site-footer, .card, .alley, .filter, .finder, .quote-card, .pp-bar, .back, [data-pop="off"]')) return null;
  if (!a.closest('main, .popup')) return null;
  let u: URL;
  try { u = new URL(a.href, location.href); } catch { return null; }
  if (SITE_HOSTS.has(u.host)) {
    const post = u.pathname.match(/^\/posts\/([^/.]+)\/?$/);
    if (post) return post[1] === location.pathname.match(/^\/posts\/([^/.]+)/)?.[1] ? null : { type: 'post', key: post[1] };
    const topic = u.pathname.match(/^\/topics\/([^/.]+)\/?$/);
    if (topic) return { type: 'topic', key: topic[1] };
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return { type: 'link', key: u.href };
}

const keyOf = (t: Target) => `${t.type}:${t.key.replace(/\/$/, '')}`;

/** A link inside a preview that points back at that preview (or one it came from) opens nothing new. */
function usable(a: HTMLAnchorElement): Target | null {
  const t = targetOf(a);
  if (!t) return null;
  const popEl = a.closest('.popup');
  if (popEl) {
    const k = keyOf(t);
    for (let p = byEl.get(popEl) ?? null; p; p = p.parent) if (p.key === k) return null;
  }
  return t;
}

/* ── Building blocks ───────────────────────────────────────────────── */

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};
const svg = (markup: string) => {
  const s = h('span', 'pp-ico');
  s.innerHTML = markup;
  return s;
};
const ICON = {
  site: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M2 14h24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M14 2.5v23" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="20" cy="20" r="3.4" fill="var(--ball-fill)" stroke="var(--ball-edge)"/></svg>',
  topic: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M4 10h12M4 14h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  wiki: '<svg viewBox="0 0 20 20" aria-hidden="true"><text x="10" y="15" text-anchor="middle" font-family="Georgia, serif" font-size="15" fill="currentColor">W</text></svg>',
  x: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3.5h3.2l9 13H13Zm11.6 0L4.6 16.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linejoin="round"/></svg>',
  web: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10h13M10 3.5c2.3 2 2.3 11 0 13M10 3.5c-2.3 2-2.3 11 0 13" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  pin: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="5.6" class="pp-ball"/><path d="M5.2 7.6c2.6 1 2.6 3.8 0 4.8M14.8 7.6c-2.6 1-2.6 3.8 0 4.8" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
  close: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

/**
 * Keep only harmless formatting from outside HTML (Wikipedia's opening
 * paragraphs). Links to other Wikipedia articles stay, so they can open
 * previews of their own; everything else is unwrapped.
 */
function clean(html: string, base?: string) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild!;
  root.querySelectorAll('sup.reference, .reference, .mw-ref, .noprint, style, link, .mw-empty-elt, [style*="display:none"]').forEach((n) => n.remove());
  const ok = new Set(['P', 'B', 'I', 'EM', 'STRONG', 'SUB', 'SUP', 'SPAN', 'BR', 'UL', 'OL', 'LI', 'A', 'ABBR']);
  const walk = (n: Element) => {
    for (const c of [...n.children]) {
      walk(c);
      if (!ok.has(c.tagName)) { c.replaceWith(...c.childNodes); continue; }
      const href = c.getAttribute('href');
      for (const at of [...c.attributes]) c.removeAttribute(at.name);
      if (c.tagName === 'A') {
        const art = href?.match(/^(?:\.\/|\/wiki\/)([^#?:]+)(#.*)?$/);
        if (base && art) { c.setAttribute('href', `${base}/wiki/${art[1]}`); c.setAttribute('rel', 'noopener'); }
        else c.replaceWith(...c.childNodes);
      }
    }
  };
  walk(root);
  return root.innerHTML;
}

const domain = (url: string) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
};

function thumb(src: string, alt: string, cls: string, w?: number, hgt?: number, href?: string) {
  const wrap = href ? Object.assign(h('a', cls), { href }) : h('div', cls);
  if (href) wrap.tabIndex = -1;
  const img = Object.assign(h('img'), { src, alt, decoding: 'async' });
  if (w && hgt) { img.width = w; img.height = hgt; }
  img.addEventListener('load', () => wrap.classList.add('is-loaded'), { once: true });
  img.addEventListener('error', () => wrap.remove(), { once: true });
  wrap.append(img);
  return wrap;
}

/* ── Contents ──────────────────────────────────────────────────────── */

function postBody(slug: string, p: PostMeta, idx: Index) {
  const body = h('div', 'pp-body pp-post');
  const href = `/posts/${slug}`;
  if (p.img) body.append(thumb(p.img.src, p.img.alt, 'pp-thumb', p.img.w, p.img.h, href));
  const text = h('div', 'pp-text');
  const meta = h('p', 'pp-meta');
  meta.append(Object.assign(h('time', '', p.date), { dateTime: p.iso }));
  for (const k of p.kind) meta.append(h('span', '', k));
  const title = h('h3', 'pp-title');
  title.append(Object.assign(h('a', '', p.title), { href }));
  const lead = h('div', 'pp-lead');
  lead.innerHTML = p.lead;
  text.append(meta, title, lead);
  if (p.tags.length) {
    const tags = h('p', 'pp-tags');
    for (const t of p.tags) tags.append(Object.assign(h('a', '', t.name), { href: `/topics/${t.slug}` }));
    text.append(tags);
  }
  body.append(text);
  const back = (p.back ?? []).filter((id) => idx.posts[id]);
  if (back.length) {
    const foot = h('p', 'pp-back');
    foot.append(h('span', '', 'Mentioned in'));
    back.forEach((id) => foot.append(Object.assign(h('a', '', idx.posts[id].title), { href: `/posts/${id}` })));
    body.append(foot);
  }
  return { body, label: 'Serve Plus One', icon: ICON.site, kind: 'site', title: p.title };
}

function topicBody(slug: string, t: { name: string; posts: string[] }, idx: Index) {
  const body = h('div', 'pp-body pp-topic');
  const head = h('div', 'pp-text');
  const meta = h('p', 'pp-meta', `Topic · ${t.posts.length} ${t.posts.length === 1 ? 'post' : 'posts'}`);
  const title = h('h3', 'pp-title');
  title.append(Object.assign(h('a', '', t.name), { href: `/topics/${slug}` }));
  head.append(meta, title);
  const list = h('ol', 'pp-list');
  for (const id of t.posts.slice(0, 12)) {
    const p = idx.posts[id];
    if (!p) continue;
    const li = h('li');
    li.append(Object.assign(h('a', '', p.title), { href: `/posts/${id}` }), h('span', '', p.date.replace(/^\d+ /, '')));
    list.append(li);
  }
  if (t.posts.length > 12) {
    const li = h('li', 'pp-more');
    li.append(Object.assign(h('a', '', `All ${t.posts.length} posts`), { href: `/topics/${slug}` }));
    list.append(li);
  }
  body.append(head, list);
  return { body, label: 'Topic', icon: ICON.topic, kind: 'site', title: t.name };
}

function linkBody(m: LinkMeta) {
  const body = h('div', `pp-body pp-${m.kind}`);
  const text = h('div', 'pp-text');
  const title = h('h3', 'pp-title');
  title.append(Object.assign(h('a', '', m.title || domain(m.url)), { href: m.url, rel: 'noopener' }));

  if (m.kind === 'wiki') {
    if (m.image) text.append(thumb(m.image, '', 'pp-float'));
    text.append(title);
    if (m.sub) text.append(h('p', 'pp-sub', m.sub));
    const ex = h('div', 'pp-lead');
    if (m.html) ex.innerHTML = clean(m.html, new URL(m.url).origin);
    else if (m.text) ex.append(h('p', '', m.text));
    text.append(ex);
  } else if (m.kind === 'x') {
    const who = h('p', 'pp-who');
    if (m.image) who.append(thumb(m.image, '', 'pp-avatar'));
    const names = h('span');
    names.append(h('strong', '', m.title || ''), h('span', '', [m.sub, m.date && new Date(m.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })].filter(Boolean).join(' · ')));
    who.append(names);
    text.append(who);
    if (m.text) text.append(h('p', 'pp-tweet', m.text));
    else text.append(title);
  } else {
    if (m.image) body.append(thumb(m.image, '', 'pp-hero'));
    text.append(title);
    if (m.text) text.append(h('p', 'pp-desc', m.text));
  }
  const foot = h('p', 'pp-url');
  foot.append(Object.assign(h('a', '', m.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')), { href: m.url, rel: 'noopener' }));
  text.append(foot);
  body.append(text);

  let icon = ICON[m.kind];
  if (m.kind === 'web' && m.icon) icon = `<img src="${m.icon.replace(/"/g, '&quot;')}" alt="" width="14" height="14" onerror="this.outerHTML=''">`;
  return { body, label: m.kind === 'wiki' ? 'Wikipedia' : m.kind === 'x' ? 'X' : m.site || domain(m.url), icon, kind: m.kind, title: m.title || domain(m.url) };
}

/** Outside link missing from the build-time list: ask Wikipedia directly, or show the address. */
async function lookup(url: string, idx: Index): Promise<LinkMeta> {
  const known = idx.links[url] ?? idx.links[url.replace(/\/$/, '')] ?? idx.links[url + '/'];
  if (known) return known;
  try {
    const u = new URL(url);
    if (/(^|\.)wikipedia\.org$/.test(u.hostname) && u.pathname.startsWith('/wiki/')) {
      const title = u.pathname.slice(6);
      const [j, lead] = await Promise.all([
        fetch(`${u.origin}/api/rest_v1/page/summary/${title}`).then((r) => r.json()),
        fetch(`${u.origin}/w/api.php?action=parse&format=json&formatversion=2&redirects=1&prop=text&section=0&disabletoc=1&origin=*&page=${title}`)
          .then((r) => r.json())
          .then((x) => wikiLead(x?.parse?.text ?? ''))
          .catch(() => ''),
      ]);
      if (j.type === 'disambiguation' || !j.title) throw new Error();
      return { url, kind: 'wiki', site: 'Wikipedia', title: j.title, sub: j.description, html: lead || j.extract_html, image: j.thumbnail?.source };
    }
  } catch { /* fall through */ }
  return { url, kind: /(^|\.)(x|twitter)\.com$/.test(domain(url)) ? 'x' : 'web', site: domain(url) };
}

function wikiLead(textHtml: string) {
  const doc = new DOMParser().parseFromString(textHtml, 'text/html');
  return [...doc.querySelectorAll('.mw-parser-output > p')]
    .filter((p) => !p.classList.contains('mw-empty-elt') && (p.textContent ?? '').trim().length > 40)
    .slice(0, 2)
    .map((p) => p.outerHTML)
    .join('');
}

/* ── Opening, placing, closing ─────────────────────────────────────── */

function lineRect(a: HTMLElement) {
  const rects = [...a.getClientRects()];
  return rects.find((r) => lastPointer.y >= r.top - 2 && lastPointer.y <= r.bottom + 2) ?? rects[rects.length - 1] ?? a.getBoundingClientRect();
}

function place(pop: Pop) {
  if (pop.pinned || !pop.link) return;
  const r = lineRect(pop.link);
  const el = pop.el;
  const w = el.offsetWidth, ht = el.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = innerHeight;
  let top: number, left: number, origin: string;
  // A preview opened from inside another one steps out to the side of it, the
  // way a rally moves across the court, so both stay readable.
  const pr = pop.parent?.el.getBoundingClientRect();
  if (pr && (vw - pr.right >= w + GAP || pr.left >= w + GAP)) {
    const right = vw - pr.right >= w + GAP;
    left = right ? pr.right + GAP : pr.left - GAP - w;
    top = Math.max(GAP, Math.min(r.top - 28, vh - ht - GAP));
    origin = right ? 'left' : 'right';
    el.style.setProperty('--pp-origin', `${origin} ${Math.round(r.top - top + r.height / 2)}px`);
  } else {
    const below = vh - r.bottom - GAP * 2, above = r.top - GAP * 2;
    if (ht <= below || below >= above) { top = Math.min(r.bottom + GAP, vh - ht - GAP); origin = 'top'; }
    else { top = r.top - GAP - ht; origin = 'bottom'; }
    top = Math.max(GAP, top);
    // Start under the pointer's end of the link, nudged right for nested previews.
    left = Math.min(r.left, lastPointer.x - 40) + (pop.depth ? 24 : 0);
    left = Math.max(GAP, Math.min(left, vw - w - GAP));
    el.style.setProperty('--pp-origin', `${Math.round(Math.max(12, Math.min(w - 12, lastPointer.x - left)))}px ${origin}`);
  }
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.dataset.side = origin;
}

function shell(depth: number, kindClass: string) {
  const el = h('div', `popup ${kindClass}`);
  el.setAttribute('role', 'dialog');
  const bar = h('div', 'pp-bar');
  const ico = h('span', 'pp-ico');
  const label = h('span', 'pp-site');
  const rally = depth ? h('span', 'pp-rally', `+${depth}`) : null;
  if (rally) rally.title = `Preview ${depth + 1} deep`;
  const pin = h('button', 'pp-btn pp-pin');
  pin.type = 'button';
  pin.title = 'Pin this preview';
  pin.setAttribute('aria-label', 'Pin this preview');
  pin.setAttribute('aria-pressed', 'false');
  pin.innerHTML = ICON.pin;
  const close = h('button', 'pp-btn pp-close');
  close.type = 'button';
  close.title = 'Close';
  close.setAttribute('aria-label', 'Close preview');
  close.innerHTML = ICON.close;
  bar.append(ico, label, ...(rally ? [rally] : []), pin, close);
  const loading = h('div', 'pp-body pp-loading');
  loading.innerHTML = '<span class="pp-bounce" aria-hidden="true"></span>';
  el.append(bar, loading);
  return el;
}

async function open(a: HTMLAnchorElement, t: Target) {
  const parentEl = a.closest('.popup');
  const parent = parentEl ? byEl.get(parentEl) ?? null : null;
  // Only one open branch at each level: close the others (unless pinned).
  for (const p of [...pops]) if (p.parent === parent && !p.pinned) close(p, true);

  const depth = parent ? parent.depth + 1 : 0;
  const el = shell(depth, t.type === 'link' ? 'pp-out' : 'pp-in');
  const pop: Pop = { el, link: a, key: keyOf(t), parent, depth, pinned: false };
  pops.push(pop);
  byEl.set(el, pop);
  byLink.set(a, pop);
  el.style.zIndex = String(60 + pops.length);
  document.body.append(el);
  place(pop);
  a.classList.add('pp-active');

  const idx = await load();
  if (pop.dying) return;
  let built: ReturnType<typeof postBody> | null = null;
  if (t.type === 'post' && idx.posts[t.key]) built = postBody(t.key, idx.posts[t.key], idx);
  else if (t.type === 'topic' && idx.topics[t.key]) built = topicBody(t.key, idx.topics[t.key], idx);
  else if (t.type === 'link') built = linkBody(await lookup(t.key, idx));
  if (pop.dying) return;
  if (!built) { close(pop, true); return; }

  el.classList.add(`pp-kind-${built.kind}`);
  el.setAttribute('aria-label', `Preview: ${built.title}`);
  const ico = el.querySelector('.pp-ico')!;
  ico.innerHTML = built.icon;
  el.querySelector('.pp-site')!.textContent = built.label;
  el.querySelector('.pp-loading')!.replaceWith(built.body);
  place(pop);
  // Images change the height once they arrive; keep the preview on screen.
  built.body.querySelectorAll('img').forEach((img) => img.addEventListener('load', () => place(pop), { once: true }));
}

function close(pop: Pop, now = false) {
  if (pop.dying) return;
  for (const c of pops.filter((p) => p.parent === pop)) {
    if (c.pinned) c.parent = null;
    else close(c, now);
  }
  pop.dying = true;
  clearTimeout(pop.closeT);
  pops.splice(pops.indexOf(pop), 1);
  if (pop.link) { byLink.delete(pop.link); pop.link.classList.remove('pp-active'); }
  if (now || calm.matches) pop.el.remove();
  else {
    pop.el.classList.add('is-leaving');
    setTimeout(() => pop.el.remove(), 140);
  }
}

const ancestors = (p: Pop | null) => {
  const out: Pop[] = [];
  for (let q = p; q; q = q.parent) out.push(q);
  return out;
};
const hold = (p: Pop | null) => ancestors(p).forEach((q) => clearTimeout(q.closeT));
const release = (p: Pop | null, keep: Pop | null = null) => {
  const keepers = new Set(ancestors(keep));
  for (const q of ancestors(p)) {
    if (q.pinned || keepers.has(q)) break;
    clearTimeout(q.closeT);
    q.closeT = window.setTimeout(() => close(q), CLOSE_DELAY);
  }
};

function pin(pop: Pop, on = !pop.pinned) {
  pop.pinned = on;
  pop.el.classList.toggle('is-pinned', on);
  pop.el.querySelector('.pp-pin')!.setAttribute('aria-pressed', String(on));
  if (on) hold(pop);
}

/* ── Wiring ────────────────────────────────────────────────────────── */

function init() {
  document.addEventListener('pointermove', (e) => { lastPointer = { x: e.clientX, y: e.clientY }; }, { passive: true });

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    const from = e.target as Element;
    const popEl = from.closest('.popup');
    if (popEl) hold(byEl.get(popEl) ?? null);
    const a = from.closest('a[href]') as HTMLAnchorElement | null;
    if (!a) return;
    const existing = byLink.get(a);
    if (existing) { hold(existing); return; }
    const t = usable(a);
    if (!t) return;
    load();
    if (pending?.a === a) return;
    if (pending) clearTimeout(pending.t);
    const warm = pops.some((p) => !p.pinned);
    pending = { a, t: window.setTimeout(() => { pending = null; open(a, t); }, warm ? OPEN_DELAY_WARM : OPEN_DELAY) };
  });

  document.addEventListener('pointerout', (e) => {
    const from = e.target as Element;
    const to = e.relatedTarget as Element | null;
    const a = from.closest('a[href]') as HTMLAnchorElement | null;
    if (a && !(to && a.contains(to))) {
      if (pending?.a === a) { clearTimeout(pending.t); pending = null; }
      const p = byLink.get(a);
      if (p && !(to && p.el.contains(to))) release(p, to?.closest('.popup') ? byEl.get(to.closest('.popup')!) ?? null : null);
    }
    const popEl = from.closest('.popup');
    if (popEl && !(to && popEl.contains(to))) {
      const p = byEl.get(popEl) ?? null;
      if (!p) return;
      if (to && p.link?.contains(to)) return;
      const toPop = to?.closest('.popup');
      const target = toPop ? byEl.get(toPop) ?? null : null;
      // Moving into a child preview keeps this one; anywhere else starts closing.
      if (target && ancestors(target).includes(p)) return;
      release(p, target);
    }
  });

  document.addEventListener('click', (e) => {
    const el = e.target as Element;
    const btn = el.closest('.pp-btn');
    if (btn) {
      const p = byEl.get(btn.closest('.popup')!);
      if (!p) return;
      if (btn.classList.contains('pp-pin')) pin(p);
      else close(p);
      return;
    }
    // Clicking a link with a preview open simply follows it; clicking elsewhere tidies up.
    if (!el.closest('.popup, a[href]')) for (const p of [...pops]) if (!p.pinned && !p.parent) close(p);
  });

  // Drag a preview by its title bar: that also pins it.
  document.addEventListener('pointerdown', (e) => {
    const bar = (e.target as Element).closest('.pp-bar');
    if (!bar || (e.target as Element).closest('.pp-btn') || e.button !== 0) return;
    const p = byEl.get(bar.closest('.popup')!);
    if (!p) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, l: p.el.offsetLeft, t: p.el.offsetTop };
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; pin(p, true); p.el.classList.add('is-dragging'); }
      const vw = document.documentElement.clientWidth;
      p.el.style.left = `${Math.max(-p.el.offsetWidth + 80, Math.min(vw - 80, start.l + dx))}px`;
      p.el.style.top = `${Math.max(0, Math.min(innerHeight - 40, start.t + dy))}px`;
    };
    const up = () => {
      p.el.classList.remove('is-dragging');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !pops.length) return;
    close(pops[pops.length - 1]);
  });

  // Previews hang off the words that opened them; if the page scrolls away, let them go.
  let y = scrollY;
  addEventListener('scroll', () => {
    if (Math.abs(scrollY - y) < 24) return;
    y = scrollY;
    for (const p of [...pops]) if (!p.pinned && !p.parent) close(p);
  }, { passive: true });

  // Mark links to our own posts in the writing (a small ball after them).
  for (const a of document.querySelectorAll<HTMLAnchorElement>('main .prose a[href]')) {
    const t = targetOf(a);
    if (t?.type === 'post') a.classList.add('pp-has-post');
  }
}

if (matchMedia('(hover: hover) and (pointer: fine)').matches) init();
