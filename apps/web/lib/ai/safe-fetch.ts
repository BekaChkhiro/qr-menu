// T3.6 — SSRF-safe fetch of a public web page for the AI menu import.
// The owner pastes any link; the server must never be talked into reading
// its own network (localhost, RFC1918, link-local, cloud metadata, …).
//
// Rules: http/https only, default ports only, every hop's hostname is resolved
// and ALL its addresses must be public; redirects are followed by hand (≤3),
// each target re-checked; 10s for the whole chain; ≤2MB body; text/html only.
//
// Residual risk: fetch() resolves the hostname again after our check, so a
// DNS-rebinding host with a ~0s TTL could still flip between the two lookups.
// Pinning the IP needs a custom undici dispatcher (no new deps allowed).

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const PAGE_FETCH_TIMEOUT_MS = 10_000;
export const PAGE_MAX_BYTES = 2 * 1024 * 1024;
export const PAGE_MAX_REDIRECTS = 3;
export const PAGE_TEXT_MAX_CHARS = 30_000;

export type SafeFetchErrorCode = 'URL_BLOCKED' | 'PAGE_UNREADABLE';

export class SafeFetchError extends Error {
  constructor(
    public readonly code: SafeFetchErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function inV4Range(ip: number, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) === (ipv4ToInt(base) & mask);
}

const PRIVATE_V4: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // RFC1918
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local + cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // RFC1918
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // RFC1918
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
];

function isPrivateIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return PRIVATE_V4.some(([base, bits]) => inV4Range(n, base, bits));
}

/** Expand an IPv6 address to its 8 hextets (handles `::` and a dotted v4 tail). */
function expandIPv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0];
  const v4Tail = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Tail) {
    const n = ipv4ToInt(v4Tail[1]);
    addr = addr.slice(0, -v4Tail[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const parts = [...head, ...Array(fill).fill('0'), ...tail].map((h) => parseInt(h, 16));
  if (parts.length !== 8 || parts.some((p) => Number.isNaN(p))) return null;
  return parts;
}

function isPrivateIPv6(ip: string): boolean {
  const h = expandIPv6(ip);
  if (!h) return true; // unparseable → refuse
  const allZeroUpTo = (n: number) => h.slice(0, n).every((x) => x === 0);
  if (allZeroUpTo(8)) return true; // ::
  if (allZeroUpTo(7) && h[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (allZeroUpTo(5) && (h[5] === 0xffff || h[5] === 0)) {
    return isPrivateIPv4(`${h[6] >> 8}.${h[6] & 0xff}.${h[7] >> 8}.${h[7] & 0xff}`);
  }
  // NAT64 64:ff9b::/96 → embedded v4
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
    return isPrivateIPv4(`${h[6] >> 8}.${h[6] & 0xff}.${h[7] >> 8}.${h[7] & 0xff}`);
  }
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local (incl. fd00:ec2::254)
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // documentation
  if (h[0] === 0x2002) {
    // 6to4 2002:a.b.c.d::/48 → embedded v4
    return isPrivateIPv4(`${h[1] >> 8}.${h[1] & 0xff}.${h[2] >> 8}.${h[2] & 0xff}`);
  }
  return false;
}

/** True when the address is not a routable public unicast address. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPrivateIPv4(ip);
  if (family === 6) return isPrivateIPv6(ip);
  return true;
}

/**
 * Parse and vet a URL: scheme, port, hostname, and every address it resolves
 * to. Throws SafeFetchError('URL_BLOCKED') when any check fails.
 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError('URL_BLOCKED', 'Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeFetchError('URL_BLOCKED', `Scheme ${url.protocol} is not allowed`);
  }
  if (url.username || url.password) {
    throw new SafeFetchError('URL_BLOCKED', 'Credentials in URLs are not allowed');
  }
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw new SafeFetchError('URL_BLOCKED', 'Only the default web ports are allowed');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw new SafeFetchError('URL_BLOCKED', 'This host is not allowed');
  }

  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      const found = await lookup(host, { all: true, verbatim: true });
      addresses = found.map((a) => a.address);
    } catch {
      throw new SafeFetchError('PAGE_UNREADABLE', 'The site address could not be resolved');
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new SafeFetchError('URL_BLOCKED', 'This address points to a private network');
  }
  return url;
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new SafeFetchError('PAGE_UNREADABLE', 'The page is too large');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new SafeFetchError('PAGE_UNREADABLE', 'The page is too large');
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/**
 * Fetch an HTML page from the public internet. Returns the raw HTML.
 * Throws SafeFetchError: URL_BLOCKED (scheme/host/IP refused, also on a
 * redirect hop) or PAGE_UNREADABLE (network error, timeout, non-2xx, not
 * HTML, too large, too many redirects).
 */
export async function fetchPublicHtml(rawUrl: string): Promise<{ url: string; html: string }> {
  const signal = AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS);
  let current = rawUrl;

  for (let hop = 0; hop <= PAGE_MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current);
    let res: Response;
    try {
      res = await fetch(url, {
        redirect: 'manual',
        signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; DigitalMenuImport/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9',
        },
      });
    } catch (err) {
      throw new SafeFetchError(
        'PAGE_UNREADABLE',
        `The page could not be loaded: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new SafeFetchError('PAGE_UNREADABLE', 'Redirect without a location');
      current = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) {
      throw new SafeFetchError('PAGE_UNREADABLE', `The site answered ${res.status}`);
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'text/html' && type !== 'application/xhtml+xml') {
      throw new SafeFetchError('PAGE_UNREADABLE', `Not an HTML page (${type || 'unknown type'})`);
    }
    try {
      return { url: url.toString(), html: await readCapped(res, PAGE_MAX_BYTES) };
    } catch (err) {
      if (err instanceof SafeFetchError) throw err;
      throw new SafeFetchError('PAGE_UNREADABLE', 'The page could not be read');
    }
  }
  throw new SafeFetchError('PAGE_UNREADABLE', 'Too many redirects');
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  euro: '€',
  hellip: '…',
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

/** Marker between the visible page text and text recovered from inline JSON. */
export const STRUCTURED_DATA_MARKER = '--- STRUCTURED DATA ---';
export const STRUCTURED_TEXT_MAX_CHARS = 20_000;

/**
 * Reduce HTML to readable text: drop scripts/styles/markup, keep line breaks.
 * T3.8 — JS-rendered sites ship their menu in JSON-LD or framework data
 * (`__NEXT_DATA__` etc.) rather than in markup; that text is recovered by
 * extractStructuredText() and appended after STRUCTURED_DATA_MARKER.
 */
export function htmlToText(html: string, maxChars = PAGE_TEXT_MAX_CHARS): string {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
  const text = decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/td|\/th|\/dt|\/dd)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
  const full = (title && text ? `${title}\n${text}` : title || text).slice(0, maxChars);
  const structured = extractStructuredText(html);
  return structured ? `${full}\n\n${STRUCTURED_DATA_MARKER}\n${structured}` : full;
}

// ── Structured data (JSON-LD, __NEXT_DATA__, other inline JSON) ─────────────

const NAME_KEY = /^(name|title|label|heading|item_?name|product_?name|dish_?name)([_-]?[a-z]{2})?$/i;
const DESCRIPTION_KEY = /^(description|desc|subtitle|ingredients)([_-]?[a-z]{2})?$/i;
const PRICE_KEY = /^(price|prices|amount|cost|base_?price|sale_?price|price_?value|low_?price|high_?price)$/i;
const CURRENCY_KEY = /^(price_?currency|currency|currency_?code)$/i;
const MAX_WALK_DEPTH = 14;
const MAX_JSON_SCRIPT_BYTES = 2 * 1024 * 1024;

function looksLikeText(value: string): boolean {
  const v = value.trim();
  if (v.length < 2 || v.length > 400) return false;
  if (/^(https?:|\/|data:|#|www\.)/i.test(v)) return false;
  // ids, hashes, slugs-without-spaces with digits mixed in
  if (!/\s/.test(v) && v.length > 24) return false;
  return /\p{L}/u.test(v);
}

function priceText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && /^\s*\d{1,6}([.,]\d{1,2})?\s*\S{0,4}\s*$/.test(value)) return value.trim();
  return null;
}

/** JSON values embedded in <script> tags that may carry page content. */
function inlineJsonBlobs(html: string): unknown[] {
  const blobs: unknown[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1].toLowerCase();
    const body = m[2].trim();
    if (!body || body.length > MAX_JSON_SCRIPT_BYTES) continue;
    const typeMatch = attrs.match(/type\s*=\s*["']?([^"'\s>]+)/);
    const type = typeMatch?.[1] ?? '';
    let candidate: string | null = null;
    if (type === 'application/ld+json' || type === 'application/json' || /id\s*=\s*["']?__next_data__/.test(attrs)) {
      candidate = body;
    } else if (!type || type === 'text/javascript' || type === 'module') {
      if (body.startsWith('{') || body.startsWith('[')) candidate = body;
      else {
        // window.__INITIAL_STATE__ = {...};
        const assign = body.match(/^(?:window|self|globalThis)\.[\w$]+\s*=\s*(\{[\s\S]*\}|\[[\s\S]*\])\s*;?$/);
        if (assign && assign[1].length > 200) candidate = assign[1];
      }
    }
    if (!candidate) continue;
    try {
      blobs.push(JSON.parse(candidate.replace(/^<!--|-->$/g, '')));
    } catch {
      // not JSON — ignore
    }
  }
  return blobs;
}

/**
 * Flatten name/description/price-like values from inline JSON into one line
 * per object ("Khachapuri — cheese bread — 15 GEL"). Bounded by depth and
 * maxChars; returns '' when nothing useful (< 20 chars) was found.
 */
export function extractStructuredText(html: string, maxChars = STRUCTURED_TEXT_MAX_CHARS): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  let total = 0;

  const push = (line: string) => {
    const clean = decodeEntities(line).replace(/\s+/g, ' ').trim();
    if (!clean || seen.has(clean) || total >= maxChars) return;
    seen.add(clean);
    lines.push(clean);
    total += clean.length + 1;
  };

  const walk = (node: unknown, depth: number) => {
    if (total >= maxChars || depth > MAX_WALK_DEPTH || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const names: string[] = [];
    const descriptions: string[] = [];
    const prices: string[] = [];
    let currency = '';
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'string') {
        if (NAME_KEY.test(key) && looksLikeText(value)) names.push(value);
        else if (DESCRIPTION_KEY.test(key) && looksLikeText(value)) descriptions.push(value);
        else if (CURRENCY_KEY.test(key) && value.length <= 4) currency = value;
      }
      if (PRICE_KEY.test(key)) {
        const p = priceText(value);
        if (p) prices.push(p);
      }
    }
    const parts = [names.join(' / '), descriptions.join(' / '), prices.length ? `${prices.join(' / ')}${currency ? ` ${currency}` : ''}` : '']
      .filter(Boolean);
    if (parts.length) push(parts.join(' — '));
    for (const value of Object.values(obj)) {
      if (value !== null && typeof value === 'object') walk(value, depth + 1);
    }
  };

  for (const blob of inlineJsonBlobs(html)) {
    walk(blob, 0);
    if (total >= maxChars) break;
  }
  const out = lines.join('\n').slice(0, maxChars);
  return out.length < 20 ? '' : out;
}

function safeCodePoint(n: number): string {
  try {
    return String.fromCodePoint(n);
  } catch {
    return ' ';
  }
}
