export const MAX_EMBED_ORIGINS = 5;

const DNS_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function normalizeEmbedOrigin(
  raw: string,
): { ok: true; origin: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a website address starting with https://.' };
  }
  if (
    trimmed.includes('*') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('@') ||
    !trimmed.toLowerCase().startsWith('https://')
  ) {
    return {
      ok: false,
      error: 'Use https:// followed by a domain name only (no path, wildcard or IP).',
    };
  }
  const rest = trimmed.slice('https://'.length);
  if (!rest || rest.includes('/') || rest.includes(':')) {
    return {
      ok: false,
      error: 'Use https:// followed by a domain name only (no path or port).',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid https:// website address.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    parsed.pathname !== '/' ||
    IPV4_RE.test(host) ||
    host.startsWith('[') ||
    !DNS_HOST_RE.test(host)
  ) {
    return {
      ok: false,
      error: 'Use https:// followed by a domain name only (no path, wildcard or IP).',
    };
  }
  return { ok: true, origin: `https://${host}` };
}

export function buildEmbedSnippet(siteAddress: string): string {
  const cleanOrigin = siteAddress.trim().replace(/\/$/, '');
  const embedUrl = `${cleanOrigin}/embed`;
  const originLiteral = JSON.stringify(cleanOrigin);
  return [
    `<iframe id="kodihq-homes-embed" src="${embedUrl}" style="width:100%;border:0;height:600px" loading="lazy" title="Available homes to rent"></iframe>`,
    `<script>`,
    `window.addEventListener("message", function (event) {`,
    `  if (event.origin !== ${originLiteral}) return;`,
    `  var frame = document.getElementById("kodihq-homes-embed");`,
    `  if (!frame || event.source !== frame.contentWindow) return;`,
    `  var data = event.data;`,
    `  if (!data || data.type !== "kodihq-embed-height" || typeof data.height !== "number") return;`,
    `  if (Number.isFinite(data.height) && data.height >= 120 && data.height <= 20000) {`,
    `    frame.style.height = Math.ceil(data.height) + "px";`,
    `  }`,
    `});`,
    `</script>`,
  ].join('\n');
}
