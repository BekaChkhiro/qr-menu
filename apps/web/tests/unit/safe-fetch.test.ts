/**
 * T3.6 — SSRF guard for the AI import link: schemes, private/loopback/
 * link-local/metadata addresses (v4 + v6), redirects re-checked per hop,
 * HTML-only, size cap. DNS and fetch are mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockLookup } = vi.hoisted(() => ({ mockLookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: mockLookup, default: { lookup: mockLookup } }));

import {
  PAGE_MAX_BYTES,
  SafeFetchError,
  assertPublicUrl,
  fetchPublicHtml,
  isPrivateAddress,
} from '@/lib/ai/safe-fetch';

const PUBLIC_IP = '93.184.216.34';

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    return err instanceof SafeFetchError ? err.code : `other: ${String(err)}`;
  }
}

function html(body = '<p>მენიუ</p>', init: ResponseInit = {}) {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    ...init,
  });
}

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.0.9',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    'fe80::1',
    'fc00::1',
    'fd00:ec2::254',
    'ff02::1',
    '64:ff9b::a9fe:a9fe',
    '2002:c0a8:0101::1',
    'not-an-ip',
  ])('blocks %s', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (ip) => {
      expect(isPrivateAddress(ip)).toBe(false);
    }
  );
});

describe('assertPublicUrl', () => {
  beforeEach(() => {
    mockLookup.mockReset();
    mockLookup.mockResolvedValue([{ address: PUBLIC_IP, family: 4 }]);
  });

  it.each([
    'file:///etc/passwd',
    'ftp://cafelinville.ge/menu',
    'javascript:alert(1)',
    'gopher://cafelinville.ge',
    'http://localhost/menu',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://2130706433/',
    'http://0x7f.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://cafelinville.ge:8080/menu',
    'http://user:pass@cafelinville.ge/',
    'not a url',
  ])('rejects %s', async (url) => {
    expect(await codeOf(assertPublicUrl(url))).toBe('URL_BLOCKED');
  });

  it('rejects a hostname that resolves to a private address (any of several)', async () => {
    mockLookup.mockResolvedValue([
      { address: PUBLIC_IP, family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    expect(await codeOf(assertPublicUrl('https://evil.example/menu'))).toBe('URL_BLOCKED');
  });

  it('rejects a hostname that resolves to IPv6 loopback', async () => {
    mockLookup.mockResolvedValue([{ address: '::1', family: 6 }]);
    expect(await codeOf(assertPublicUrl('https://evil.example/'))).toBe('URL_BLOCKED');
  });

  it('accepts a public https URL', async () => {
    const url = await assertPublicUrl('https://cafelinville.ge/menu');
    expect(url.hostname).toBe('cafelinville.ge');
    expect(mockLookup).toHaveBeenCalledWith('cafelinville.ge', { all: true, verbatim: true });
  });

  it('reports PAGE_UNREADABLE when DNS fails', async () => {
    mockLookup.mockRejectedValue(new Error('ENOTFOUND'));
    expect(await codeOf(assertPublicUrl('https://nope.invalid/'))).toBe('PAGE_UNREADABLE');
  });
});

describe('fetchPublicHtml', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    mockLookup.mockReset();
    fetchMock.mockReset();
    mockLookup.mockImplementation(async (host: string) =>
      host === 'internal.example'
        ? [{ address: '192.168.0.10', family: 4 }]
        : [{ address: PUBLIC_IP, family: 4 }]
    );
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the HTML of a public page without following redirects automatically', async () => {
    fetchMock.mockResolvedValue(html('<h1>მენიუ</h1>'));
    const page = await fetchPublicHtml('https://cafelinville.ge/menu');
    expect(page.html).toBe('<h1>მენიუ</h1>');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
  });

  it('follows a public redirect after re-checking it', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: '/ka/menu' } }))
      .mockResolvedValueOnce(html());
    const page = await fetchPublicHtml('https://cafelinville.ge/menu');
    expect(page.url).toBe('https://cafelinville.ge/ka/menu');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('blocks a redirect to a private IP literal', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
    );
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/menu'))).toBe('URL_BLOCKED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks a redirect to a host that resolves privately', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { location: 'https://internal.example/admin' } })
    );
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/menu'))).toBe('URL_BLOCKED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after 3 redirects', async () => {
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: 'https://cafelinville.ge/loop' } })
    );
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/menu'))).toBe('PAGE_UNREADABLE');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('refuses non-HTML content', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { headers: { 'content-type': 'application/json' } }));
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/menu.json'))).toBe('PAGE_UNREADABLE');
  });

  it('refuses a page over the size cap (declared or streamed)', async () => {
    fetchMock.mockResolvedValueOnce(
      html('x', { headers: { 'content-type': 'text/html', 'content-length': String(PAGE_MAX_BYTES + 1) } })
    );
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/a'))).toBe('PAGE_UNREADABLE');

    fetchMock.mockResolvedValueOnce(html('x'.repeat(PAGE_MAX_BYTES + 10)));
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/b'))).toBe('PAGE_UNREADABLE');
  });

  it('maps HTTP errors and network failures to PAGE_UNREADABLE', async () => {
    fetchMock.mockResolvedValueOnce(html('nope', { status: 404 }));
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/404'))).toBe('PAGE_UNREADABLE');
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    expect(await codeOf(fetchPublicHtml('https://cafelinville.ge/slow'))).toBe('PAGE_UNREADABLE');
  });
});
