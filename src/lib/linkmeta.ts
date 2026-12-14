/**
 * Link previews for outside links (the hover pop-ups). Every link that appears
 * in a post or on the About page is looked up once when the site builds, so
 * readers' browsers never have to fetch other sites themselves:
 *   - Wikipedia: the article summary (title, short description, intro, picture)
 *   - X posts and profiles: author, text, date (via the public fxtwitter API)
 *   - anything else: the page's title, description, picture and icon
 * If a site can't be reached, the pop-up still shows the address.
 */
import { getQuote, QUOTE_LINE } from './quotes';

export interface LinkMeta {
  url: string;
  kind: 'wiki' | 'x' | 'web';
  site: string;
  title?: string;
  /** Short line under the title (Wikipedia's description, an X handle, …) */
  sub?: string;
  /** Plain text, or for Wikipedia a little trusted HTML from its API */
  text?: string;
  html?: string;
  image?: string;
  icon?: string;
  date?: string;
}

const UA = 'ServePlusOne/1.0 (+https://serveplusone.co; link previews)';
const cache = new Map<string, Promise<LinkMeta>>();
const host = (u: URL) => u.hostname.replace(/^www\./, '');

const decode = (s = '') =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

async function get(url: string, accept = 'text/html') {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept }, redirect: 'follow', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${res.status}`);
  return res;
}

/** The first paragraphs of a Wikipedia article, links and all (cleaned up in the browser). */
export function wikiLead(textHtml: string) {
  return (textHtml.match(/<p\b[^>]*>[\s\S]*?<\/p>/g) ?? [])
    .filter((p) => !/mw-empty-elt/.test(p) && p.replace(/<[^>]+>/g, '').trim().length > 40)
    .slice(0, 2)
    .join('');
}

async function wiki(u: URL): Promise<LinkMeta> {
  const title = decodeURIComponent(u.pathname.replace(/^\/wiki\//, ''));
  const api = `${u.origin}/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
  const parse = `${u.origin}/w/api.php?action=parse&format=json&formatversion=2&redirects=1&prop=text&section=0&disabletoc=1&page=${encodeURIComponent(title)}`;
  const [j, lead] = await Promise.all([
    get(api, 'application/json').then((r) => r.json()),
    get(parse, 'application/json').then((r) => r.json()).then((x) => wikiLead(x?.parse?.text ?? '')).catch(() => ''),
  ]);
  return {
    url: u.href,
    kind: 'wiki',
    site: 'Wikipedia',
    title: j.title,
    sub: j.description,
    html: lead || j.extract_html,
    text: j.extract,
    image: j.thumbnail?.source,
  };
}

async function xProfile(u: URL, handle: string): Promise<LinkMeta> {
  const r = await fetch(`https://api.fxtwitter.com/${handle}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status}`);
  const j = await r.json();
  const p = j.user ?? {};
  return {
    url: u.href,
    kind: 'x',
    site: 'X',
    title: p.name ?? `@${handle}`,
    sub: `@${p.screen_name ?? handle}`,
    text: p.description,
    image: p.avatar_url?.replace('_normal', '_200x200'),
  };
}

async function xPost(u: URL): Promise<LinkMeta> {
  const q = await getQuote(u.href);
  return {
    url: q.url,
    kind: 'x',
    site: 'X',
    title: q.name ?? `@${q.handle}`,
    sub: `@${q.handle}`,
    text: q.text,
    date: q.date?.toISOString(),
  };
}

async function web(u: URL): Promise<LinkMeta> {
  const res = await get(u.href);
  const html = (await res.text()).slice(0, 400_000);
  const head = html.split(/<\/head>/i)[0];
  const meta = (key: string) => {
    for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
      const name = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
      if (name === key) return decode(tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1]);
    }
  };
  const abs = (v?: string) => {
    try { return v ? new URL(v, res.url).href : undefined; } catch { return undefined; }
  };
  const iconTag = (head.match(/<link\b[^>]*rel\s*=\s*["'][^"']*icon[^"']*["'][^>]*>/gi) ?? [])
    .map((t) => t.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1])
    .filter(Boolean)
    .pop();
  return {
    url: u.href,
    kind: 'web',
    site: meta('og:site_name') || host(u),
    title: meta('og:title') || meta('twitter:title') || decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]),
    text: meta('og:description') || meta('description') || meta('twitter:description'),
    image: abs(meta('og:image') || meta('twitter:image')),
    icon: abs(iconTag) ?? abs('/favicon.ico'),
  };
}

export function getLinkMeta(href: string): Promise<LinkMeta> {
  let u: URL;
  try { u = new URL(href); } catch { return Promise.resolve({ url: href, kind: 'web', site: href }); }
  const key = u.href;
  if (!cache.has(key)) {
    cache.set(
      key,
      (async () => {
        try {
          if (/(^|\.)wikipedia\.org$/.test(u.hostname) && u.pathname.startsWith('/wiki/')) return await wiki(u);
          if (QUOTE_LINE.test(u.href)) return await xPost(u);
          const profile = /^(?:www\.)?(?:x|twitter)\.com$/i.test(u.hostname) && u.pathname.match(/^\/(\w{1,15})\/?$/);
          if (profile) return await xProfile(u, profile[1]);
          return await web(u);
        } catch (e) {
          console.warn(`[serveplusone] no preview for ${u.href} (${(e as Error).message}); showing the address only.`);
          return { url: u.href, kind: /(^|\.)wikipedia\.org$/.test(u.hostname) ? 'wiki' : /(^|\.)(x|twitter)\.com$/.test(u.hostname) ? 'x' : 'web', site: host(u) } as LinkMeta;
        }
      })(),
    );
  }
  return cache.get(key)!;
}

/** Outside links in a chunk of HTML. */
export function externalLinks(html: string): string[] {
  return [...html.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => decode(m[1]));
}
