/**
 * Everything the hover pop-ups need, in one small file the browser fetches the
 * first time someone hovers a link: our posts, our topics, and every outside
 * link used on the site (looked up at build time, see lib/linkmeta.ts).
 */
import type { APIRoute } from 'astro';
import { getImage } from 'astro:assets';
import { getPosts, allTags, tagSlug, readingMinutes, fmtDate, isoDate } from '../lib/posts';
import { getLinkMeta, externalLinks } from '../lib/linkmeta';
import { SITE } from '../site.config';

const esc = (s = '') => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const GET: APIRoute = async () => {
  const posts = await getPosts();

  const postData: Record<string, unknown> = {};
  // Links on the About page, plus every outside link in the posts (added below).
  const outside = new Set<string>([SITE.author.url, ...SITE.author.sameAs, 'https://theracquet.substack.com/', 'https://courtspeed.com/', 'https://tennistower.co/']);
  for (const p of posts) {
    const d = p.data;
    const img = d.images[0];
    const thumb = img ? await getImage({ src: img.src, width: Math.min(840, img.src.width), format: 'webp', quality: 80 }) : undefined;
    // The opening words: the summary, or (when the post has a Summary: line and
    // starts straight in) its first paragraph, links and all.
    const first = p.blocks.find((b) => b.type === 'text') as { html: string } | undefined;
    const firstPara = first?.html.match(/<p>[\s\S]*?<\/p>/)?.[0];
    const lead = !d.dek && firstPara ? firstPara : `<p>${esc(d.description)}</p>`;
    const kind = [
      d.kind === 'essay' ? `Essay, ${readingMinutes(p.body)} min read` : '',
      d.images.length > 1 ? `${d.images.length} charts` : '',
      d.videos.length ? 'Video' : '',
    ].filter(Boolean);
    postData[p.id] = {
      title: d.title,
      date: fmtDate(d.date),
      iso: isoDate(d.date),
      kind,
      lead,
      img: thumb && img ? { src: thumb.src, w: thumb.attributes.width ?? img.src.width, h: thumb.attributes.height ?? img.src.height, alt: img.alt } : undefined,
      tags: d.tags.map((t) => ({ name: t, slug: tagSlug(t) })),
    };
    for (const b of p.blocks) if (b.type === 'text') externalLinks(b.html).forEach((u) => outside.add(u));
    if (d.source) outside.add(d.source.url);
  }

  // Backlinks: which of our posts link to each post.
  for (const p of posts) {
    for (const b of p.blocks) {
      if (b.type !== 'text') continue;
      for (const m of b.html.matchAll(/href="(?:https?:\/\/(?:www\.)?serveplusone\.co)?\/posts\/([^"/#?.]+)/g)) {
        const target = postData[m[1]] as { back?: string[] } | undefined;
        if (target && m[1] !== p.id) (target.back ??= []).includes(p.id) || target.back.push(p.id);
      }
    }
  }

  const topics: Record<string, unknown> = {};
  for (const t of allTags(posts)) {
    topics[t.slug] = { name: t.name, posts: posts.filter((p) => p.data.tags.includes(t.name)).map((p) => p.id) };
  }

  const links: Record<string, unknown> = {};
  await Promise.all(
    [...outside].map(async (u) => {
      const m = await getLinkMeta(u);
      links[u] = m;
      if (m.url !== u) links[m.url] = m;
    }),
  );

  return new Response(JSON.stringify({ posts: postData, topics, links }), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
};
