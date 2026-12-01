import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { AppError } from '../../../common/errors/app-error.js';
import { RESERVED_SLUGS, slugProblem } from '../rules/slug.js';

export const MAX_EMBED_ORIGINS = 5;

const DNS_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export interface SiteMeta {
  title: string;
  description: string;
  image: string | null;
  url: string;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function injectMeta(indexHtml: string, m: SiteMeta): string {
  const title = escapeHtml(m.title);
  const description = escapeHtml(m.description);
  const url = escapeHtml(m.url);
  const tags = [
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    ...(m.image ? [`<meta property="og:image" content="${escapeHtml(m.image)}">`] : []),
    `<meta property="og:url" content="${url}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join('\n    ');

  let out = indexHtml.replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  if (!/<title>/i.test(out)) {
    out = out.replace(/<head>/i, `<head>\n    <title>${title}</title>`);
  }
  if (/<\/head>/i.test(out)) {
    return out.replace(/<\/head>/i, `    ${tags}\n  </head>`);
  }
  return `${out}\n${tags}`;
}

export function siteSlugFromHost(host: string, siteDomain: string): string | null {
  const cleanHost = host.trim().toLowerCase().replace(/:\d+$/, '');
  const cleanDomain = siteDomain.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\.+/, '');
  if (!cleanHost || !cleanDomain) return null;
  const suffix = `.${cleanDomain}`;
  if (!cleanHost.endsWith(suffix)) return null;
  const sub = cleanHost.slice(0, cleanHost.length - suffix.length);
  if (!sub || sub.includes('.')) return null;
  if (RESERVED_SLUGS.has(sub)) return null;
  if (slugProblem(sub) !== null) return null;
  return sub;
}

export function isEmbedPath(rawPath: string | undefined): boolean {
  const clean = (rawPath ?? '/').split(/[?#]/)[0] ?? '/';
  const normalized = clean.startsWith('/') ? clean : `/${clean}`;
  return normalized === '/embed';
}

/**
 * Validates `HostSite.embedOrigins` (up to 5 origins, each `https://` + DNS host only:
 * no `http://`, no path, no wildcard, no IP literal, no port, no query/hash/credentials).
 */
export function cleanEmbedOrigins(raw: string[]): string[] {
  if (!Array.isArray(raw)) {
    throw AppError.fieldInvalid('embedOrigins', 'Provide a list of website addresses');
  }
  if (raw.length > MAX_EMBED_ORIGINS) {
    throw AppError.fieldInvalid(
      'embedOrigins',
      `Add at most ${MAX_EMBED_ORIGINS} website addresses`,
    );
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw AppError.fieldInvalid('embedOrigins', 'Each website address must be text');
    }
    const trimmed = item.trim();
    if (!trimmed) {
      throw AppError.fieldInvalid('embedOrigins', 'Website address cannot be empty');
    }
    if (
      trimmed.includes('*') ||
      trimmed.includes('?') ||
      trimmed.includes('#') ||
      trimmed.includes('@') ||
      !trimmed.toLowerCase().startsWith('https://')
    ) {
      throw AppError.fieldInvalid(
        'embedOrigins',
        'Use https:// followed by a domain name only (no path, wildcard or IP)',
      );
    }
    const rest = trimmed.slice('https://'.length);
    if (!rest || rest.includes('/') || rest.includes(':')) {
      throw AppError.fieldInvalid(
        'embedOrigins',
        'Use https:// followed by a domain name only (no path, port or IP)',
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw AppError.fieldInvalid('embedOrigins', 'Use https:// followed by a valid domain name');
    }
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.port !== '' ||
      parsed.pathname !== '/' ||
      isIP(host) !== 0 ||
      host.startsWith('[') ||
      !DNS_HOST_RE.test(host)
    ) {
      throw AppError.fieldInvalid(
        'embedOrigins',
        'Use https:// followed by a domain name only (no path, wildcard or IP)',
      );
    }
    const canonical = `https://${host}`;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

/**
 * Content-Security-Policy for a host booking-site page. Same as the API's helmet default, plus
 * the sha256 of each inline <script> in this exact page (the web app's theme stamp), so it runs
 * without opening `script-src` to 'unsafe-inline'. Hashes come from the HTML being served, so
 * an edit to that script can't silently break the page.
 */
export function siteCsp(html: string, frameAncestors: string = "'self'"): string {
  const hashes: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1] ?? '';
    if (body.trim())
      hashes.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  return (
    [
      "default-src 'self'",
      "base-uri 'self'",
      "font-src 'self' https: data:",
      "form-action 'self'",
      `frame-ancestors ${frameAncestors}`,
      "img-src 'self' data:",
      "object-src 'none'",
      `script-src 'self'${hashes.length ? ` ${hashes.join(' ')}` : ''}`,
      "script-src-attr 'none'",
      "style-src 'self' https: 'unsafe-inline'",
      'upgrade-insecure-requests',
    ].join(';') + ';'
  );
}
