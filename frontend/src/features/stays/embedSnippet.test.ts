import { describe, expect, it } from 'vitest';
import { buildEmbedSnippet, normalizeEmbedOrigin } from './embedSnippet';

describe('embedSnippet helpers', () => {
  it('builds an iframe + resize script pointing at /embed and checking event.origin and shape', () => {
    const snippet = buildEmbedSnippet('https://amani-homes.kodihq.co.ke/');
    expect(snippet).toContain('src="https://amani-homes.kodihq.co.ke/embed"');
    expect(snippet).toContain('loading="lazy"');
    expect(snippet).toContain('event.origin !== "https://amani-homes.kodihq.co.ke"');
    expect(snippet).toContain('event.source !== frame.contentWindow');
    expect(snippet).toContain('data.type !== "kodihq-embed-height"');
    expect(snippet).toContain('typeof data.height !== "number"');
  });

  it('accepts https:// DNS hostnames and rejects paths, http://, wildcards, ports and IPs', () => {
    expect(normalizeEmbedOrigin(' https://Agency.Example ')).toEqual({
      ok: true,
      origin: 'https://agency.example',
    });
    expect(normalizeEmbedOrigin('http://agency.example').ok).toBe(false);
    expect(normalizeEmbedOrigin('https://agency.example/homes').ok).toBe(false);
    expect(normalizeEmbedOrigin('https://*.agency.example').ok).toBe(false);
    expect(normalizeEmbedOrigin('https://127.0.0.1').ok).toBe(false);
    expect(normalizeEmbedOrigin('https://agency.example:3000').ok).toBe(false);
  });
});
