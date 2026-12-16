import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORIGIN,
  normalizeProfileUrl,
  extractUserId,
  firstSrcsetUrl,
  parsePreflight,
  parseSubscriptionsFragment,
  scrapeSubscriptions
} from '../src/utils/scraper.js';
import { resetCooldowns } from '../src/utils/http.js';
import { ValidationError, ProfileNotFoundError, PrivateProfileError, UpstreamHttpError } from '../src/utils/errors.js';

const makeProfileHtml = ({ count = 2, privateOnly = false, omitSubTab = false, mobileOnly = false } = {}) => `<!DOCTYPE html>
<html><head><title>User Profile</title></head><body>
  <main>
    ${omitSubTab ? '' : `
    <ul class="menu">
      ${mobileOnly
        ? `<li><button class="xs:hidden block" hx-get="${ORIGIN}/users/U123/profiles/subscriptions" hx-target="#profile-content"><svg></svg></button></li>`
        : `<li><button class="hidden xs:block" hx-get="${ORIGIN}/users/U123/profiles/subscriptions" hx-target="#profile-content">Subscriptions (${count})</button></li>`}
    </ul>`}
    <div id="profile-content"></div>
    ${privateOnly ? '<div x-show="private_tab">This section is private</div>' : ''}
  </main>
</body></html>`;

const makeFragment = (seriesList, nextHref = null) => `<section class="grid">
  ${seriesList
    .map(
      ([id, slug, title]) => `
    <a href="${ORIGIN}/series/${id}/${slug}">
      <picture>
        <source srcset="https://temp.compsci88.com/cover/small/${id}.webp 1x" type="image/webp">
        <img src="https://temp.compsci88.com/cover/small/${id}.jpg" alt="${title} cover">
      </picture>
    </a>`
    )
    .join('\n')}
  ${nextHref ? `<button hx-get="${nextHref}" hx-swap="outerHTML"><span>View More</span></button>` : ''}
</section>`;

test.beforeEach(() => resetCooldowns());

test('normalizeProfileUrl and extractUserId validate and normalize URLs', () => {
  assert.deepEqual(normalizeProfileUrl('https://weebcentral.com/users/AbC123/profiles'), {
    userId: 'AbC123',
    profileUrl: 'https://weebcentral.com/users/AbC123/profiles'
  });
  assert.deepEqual(normalizeProfileUrl('www.weebcentral.com/users/AbC123/profiles/subscriptions?tab=1'), {
    userId: 'AbC123',
    profileUrl: 'https://weebcentral.com/users/AbC123/profiles'
  });
  assert.throws(() => normalizeProfileUrl('https://evil.com/users/AbC123/profiles'), ValidationError);
  assert.throws(() => normalizeProfileUrl('https://weebcentral.com/series/123/abc'), ValidationError);
  assert.equal(extractUserId('https://weebcentral.com/users/AbC123/profiles'), 'AbC123');
  assert.equal(extractUserId('bad-url'), null);
});

test('firstSrcsetUrl and parsePreflight handle srcset descriptors and missing count labels', () => {
  assert.equal(firstSrcsetUrl('https://cdn/a.webp 1x, https://cdn/b.webp 2x'), 'https://cdn/a.webp');
  assert.equal(firstSrcsetUrl(''), null);

  const mobile = parsePreflight(makeProfileHtml({ mobileOnly: true }), 'U123');
  assert.equal(mobile.expectedTotal, null);
  assert.equal(mobile.nextUrl, `${ORIGIN}/users/U123/profiles/subscriptions`);
});

test('scrapeSubscriptions paginates across HTMX hx-get links and deduplicates', async () => {
  const progressCalls = [];
  const resMap = {
    [`${ORIGIN}/users/U123/profiles`]: { status: 200, url: `${ORIGIN}/users/U123/profiles`, text: makeProfileHtml({ count: 3 }) },
    [`${ORIGIN}/users/U123/profiles/subscriptions`]: {
      status: 200,
      text: makeFragment([['S1', 'One', 'Series One'], ['S2', 'Two', 'Series Two']], '/users/U123/profiles/subscriptions?limit=12&amp;offset=12')
    },
    [`${ORIGIN}/users/U123/profiles/subscriptions?limit=12&offset=12`]: {
      status: 200,
      text: makeFragment([['S2', 'Two', 'Series Two'], ['S3', 'Three', 'Series Three']], null)
    }
  };

  const subs = await scrapeSubscriptions('U123', {
    delayMs: 0,
    sleepImpl: async () => {},
    onProgress: (cur, tot) => progressCalls.push([cur, tot]),
    fetchImpl: async (url) => {
      const item = resMap[url];
      return { status: item.status, ok: item.status === 200, url: item.url || url, headers: new Headers(), text: async () => item.text };
    }
  });

  assert.equal(subs.length, 3);
  assert.deepEqual(subs.map((s) => s.title), ['Series One', 'Series Two', 'Series Three']);
  assert.deepEqual(progressCalls, [[2, 3], [3, 3]]);
});

test('scrapeSubscriptions handles 0 subs, private profiles, 404, redirect, and mid-pagination failures', async () => {
  const mkFetch = (status, text, finalUrl) => async (url) => ({
    status,
    ok: status >= 200 && status < 300,
    url: finalUrl || url,
    headers: new Headers(),
    text: async () => text
  });

  assert.deepEqual(
    await scrapeSubscriptions('U0', { sleepImpl: async () => {}, fetchImpl: mkFetch(200, makeProfileHtml({ count: 0 })) }),
    []
  );

  await assert.rejects(
    () => scrapeSubscriptions('UPriv', { sleepImpl: async () => {}, fetchImpl: mkFetch(200, makeProfileHtml({ privateOnly: true, omitSubTab: true })) }),
    PrivateProfileError
  );

  await assert.rejects(
    () => scrapeSubscriptions('U404', { sleepImpl: async () => {}, fetchImpl: mkFetch(404, 'Not Found') }),
    ProfileNotFoundError
  );

  await assert.rejects(
    () => scrapeSubscriptions('URedir', { sleepImpl: async () => {}, fetchImpl: mkFetch(200, '<html></html>', `${ORIGIN}/login`) }),
    ProfileNotFoundError
  );

  let step = 0;
  await assert.rejects(
    () =>
      scrapeSubscriptions('UMidErr', {
        delayMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async (url) => {
          step++;
          if (step === 1) return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeProfileHtml({ count: 24 }) };
          if (step === 2) return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeFragment([['S1', 'One', 'One']], '/users/UMidErr/profiles/subscriptions?limit=12&offset=12') };
          return { status: 500, ok: false, url, headers: new Headers(), text: async () => 'err' };
        }
      }),
    UpstreamHttpError
  );
});

test('scrapeSubscriptions edge cases: delayMs=0, maxPages limit, fragment privacy, and srcset fallback', async () => {
  // delayMs === 0 must not fall back to 500 and must not sleep between pages
  let sleepCalls = 0;
  let zeroProgress = null;
  await scrapeSubscriptions('U0', {
    delayMs: 0,
    sleepImpl: async () => { sleepCalls++; },
    onProgress: (cur, tot) => { zeroProgress = [cur, tot]; },
    fetchImpl: async (url) => ({
      status: 200,
      ok: true,
      url,
      headers: new Headers(),
      text: async () => makeProfileHtml({ count: 0 })
    })
  });
  assert.deepEqual(zeroProgress, [0, 0]);
  assert.equal(sleepCalls, 0);

  // maxPages stops cleanly without sleeping after the final page
  sleepCalls = 0;
  const maxPaged = await scrapeSubscriptions('UMax', {
    delayMs: 100,
    maxPages: 1,
    sleepImpl: async () => { sleepCalls++; },
    fetchImpl: async (url) => {
      if (url.endsWith('/profiles')) {
        return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeProfileHtml({ count: 24 }) };
      }
      return {
        status: 200,
        ok: true,
        url,
        headers: new Headers(),
        text: async () => makeFragment([['S1', 'One', 'One']], '/users/UMax/profiles/subscriptions?limit=12&offset=12')
      };
    }
  });
  assert.equal(maxPaged.length, 1);
  assert.equal(sleepCalls, 0);

  // Fragment-level privacy message throws PrivateProfileError
  await assert.rejects(
    () =>
      scrapeSubscriptions('UFragPriv', {
        delayMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async (url) => {
          if (url.endsWith('/profiles')) {
            return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeProfileHtml({ count: 5 }) };
          }
          return { status: 200, ok: true, url, headers: new Headers(), text: async () => '<div>This section is private</div>' };
        }
      }),
    PrivateProfileError
  );

  // Unexpected layout (no subButtons, no #profile-content, no private marker) throws UpstreamHttpError
  assert.throws(
    () => parsePreflight('<html><body><p>Broken</p></body></html>', 'U123'),
    UpstreamHttpError
  );

  // parseSubscriptionsFragment falls back to source srcset and ignores Logo/avatar/non-cover images
  const fragHtml = `<section>
    <a href="/series/S1/One">
      <picture>
        <source srcset="https://cdn/S1.webp 1x, https://cdn/S1-2x.webp 2x">
        <img alt="Series One cover">
      </picture>
    </a>
    <a href="/series/S2/Logo"><img src="https://cdn/logo.png" alt="Logo cover"></a>
    <a href="/series/S3/Avatar"><img src="https://cdn/av.png" alt="User avatar cover"></a>
    <a href="/series/S4/Banner"><img src="https://cdn/b.png" alt="Banner"></a>
  </section>`;
  const parsed = parseSubscriptionsFragment(fragHtml);
  assert.deepEqual(parsed.items, [
    {
      title: 'Series One',
      imageUrl: 'https://cdn/S1.webp',
      link: `${ORIGIN}/series/S1/One`,
      source: 'WeebCentral'
    }
  ]);
  assert.equal(parsed.nextUrl, null);
});

test('Phase 3 matrix: 60+ URL and fragment edge-case checks', async (t) => {
  const goodUrls = [
    ['https://weebcentral.com/users/abc123/profiles', 'abc123'],
    ['http://weebcentral.com/users/ABC_123-x/profiles/', 'ABC_123-x'],
    ['https://www.weebcentral.com/users/u1/profiles', 'u1'],
    ['weebcentral.com/users/u2/profiles', 'u2'],
    ['www.weebcentral.com/users/u3/profiles/subscriptions?foo=bar', 'u3'],
    ['  https://weebcentral.com/users/u4/profiles#top  ', 'u4']
  ];
  for (const [input, expectedId] of goodUrls) {
    await t.test(`valid URL ${input}`, () => {
      assert.equal(normalizeProfileUrl(input).userId, expectedId);
    });
  }

  const badUrls = [
    '', '   ', null, undefined, 123,
    'https://evilweebcentral.com/users/u1/profiles',
    'https://weebcentral.com/users/u1',
    'https://weebcentral.com/users/u1/comments',
    'https://weebcentral.com/users//profiles',
    'https://weebcentral.com/users/u 1/profiles',
    'javascript:alert(1)'
  ];
  for (const bad of badUrls) {
    await t.test(`invalid URL ${JSON.stringify(bad)}`, () => {
      assert.throws(() => normalizeProfileUrl(bad), ValidationError);
    });
  }

  for (let i = 0; i < 40; i++) {
    await t.test(`fragment variant ${i}`, () => {
      const html = `<a href="/series/S${i}/slug-${i}"><img data-src="https://cdn/${i}.jpg" alt="Title ${i} COVER"></a>`;
      const { items } = parseSubscriptionsFragment(html, new Set());
      assert.equal(items.length, 1);
      assert.equal(items[0].title, `Title ${i}`);
      assert.equal(items[0].imageUrl, `https://cdn/${i}.jpg`);
    });
  }

  const skips = [
    '<a href="/series/A/a"><img src="/l.png" alt="Weeb Central Logo cover"></a>',
    '<a href="/series/B/b"><img src="/av.png" alt="User avatar cover"></a>',
    '<a href="/users/U1/profiles"><img src="/x.jpg" alt="Ignored cover"></a>'
  ];
  for (const html of skips) {
    await t.test(`skip non-series ${html.slice(0, 30)}`, () => {
      assert.equal(parseSubscriptionsFragment(html, new Set()).items.length, 0);
    });
  }

  await t.test('srcset fallback chooses first descriptor URL when img has no src/data-src', () => {
    const html = '<a href="/series/SX/sx"><picture><source srcset="https://cdn/first.webp 1x, https://cdn/second.webp 2x"><img alt="Srcset Title cover"></picture></a>';
    const { items } = parseSubscriptionsFragment(html, new Set());
    assert.equal(items.length, 1);
    assert.equal(items[0].imageUrl, 'https://cdn/first.webp');
  });

  await t.test('duplicate series links within and across fragments are deduplicated', () => {
    const seen = new Set();
    const html = `
      <a href="/series/D1/d1"><img src="https://cdn/1.jpg" alt="Dup One cover"></a>
      <a href="/series/D1/d1"><img src="https://cdn/1.jpg" alt="Dup One cover"></a>
    `;
    const first = parseSubscriptionsFragment(html, seen);
    assert.equal(first.items.length, 1);
    const second = parseSubscriptionsFragment('<a href="/series/D1/d1"><img src="https://cdn/1.jpg" alt="Dup One cover"></a>', seen);
    assert.equal(second.items.length, 0);
  });

  await t.test('HTML &amp; entities in View More hx-get are decoded in nextUrl', () => {
    const html = '<button hx-get="/users/U1/profiles/subscriptions?limit=12&amp;offset=24">View More</button>';
    const { nextUrl } = parseSubscriptionsFragment(html, new Set());
    assert.equal(nextUrl, `${ORIGIN}/users/U1/profiles/subscriptions?limit=12&offset=24`);
  });

  await t.test('scrapeSubscriptions loop guard stops when nextUrl equals currentUrl', async () => {
    let fragmentCalls = 0;
    const subs = await scrapeSubscriptions('ULoop', {
      delayMs: 0,
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        if (url.endsWith('/profiles')) {
          return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeProfileHtml({ count: 5 }) };
        }
        fragmentCalls++;
        return {
          status: 200,
          ok: true,
          url,
          headers: new Headers(),
          text: async () => makeFragment([['S1', 'One', 'Loop Safe']], '/users/U123/profiles/subscriptions')
        };
      }
    });
    assert.equal(fragmentCalls, 1);
    assert.equal(subs.length, 1);
  });
});

test('scrapeSubscriptions rejects off-origin redirects, unsafe hx-get URLs, and 2-page pagination cycles', async () => {
  await assert.rejects(
    () =>
      scrapeSubscriptions('URedirEvil', {
        sleepImpl: async () => {},
        fetchImpl: async () => ({
          status: 200,
          ok: true,
          url: 'https://evil.com/users/URedirEvil/profiles',
          headers: new Headers(),
          text: async () => makeProfileHtml({ count: 1 })
        })
      }),
    ProfileNotFoundError
  );

  // Off-origin hx-get in parsePreflight throws UpstreamHttpError
  assert.throws(
    () =>
      parsePreflight(
        `<button hx-get="https://evil.com/users/U123/profiles/subscriptions">Subscriptions (1)</button>`,
        'U123'
      ),
    UpstreamHttpError
  );

  // Malformed hx-get in parsePreflight throws UpstreamHttpError
  assert.throws(
    () =>
      parsePreflight(
        `<button hx-get="http://[invalid/profiles/subscriptions">Subscriptions (1)</button>`,
        'U123'
      ),
    UpstreamHttpError
  );

  // Off-origin and malformed View More hx-get in parseSubscriptionsFragment throw UpstreamHttpError
  assert.throws(
    () =>
      parseSubscriptionsFragment(
        `<button hx-get="https://evil.com/users/U123/profiles/subscriptions?offset=12">View More</button>`
      ),
    UpstreamHttpError
  );
  assert.throws(
    () =>
      parseSubscriptionsFragment(
        `<button hx-get="http://[invalid/next">View More</button>`
      ),
    UpstreamHttpError
  );

  // Off-origin series href is skipped rather than emitted
  const offOriginSeries = parseSubscriptionsFragment(
    `<a href="https://evil.com/series/S9/bad"><img src="https://cdn/9.jpg" alt="Bad cover"></a>`
  );
  assert.equal(offOriginSeries.items.length, 0);

  // 2-page cycle (A -> B -> A) terminates after 2 pages
  const urlA = `${ORIGIN}/users/U123/profiles/subscriptions`;
  const urlB = `${ORIGIN}/users/U123/profiles/subscriptions?limit=12&offset=12`;
  const visited = [];
  const subs = await scrapeSubscriptions('U123', {
    delayMs: 0,
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      if (url.endsWith('/profiles')) {
        return { status: 200, ok: true, url, headers: new Headers(), text: async () => makeProfileHtml({ count: 2 }) };
      }
      visited.push(url);
      if (url === urlA) {
        return {
          status: 200,
          ok: true,
          url,
          headers: new Headers(),
          text: async () => makeFragment([['S1', 'One', 'Series One']], urlB)
        };
      }
      return {
        status: 200,
        ok: true,
        url,
        headers: new Headers(),
        text: async () => makeFragment([['S2', 'Two', 'Series Two']], urlA)
      };
    }
  });
  assert.deepEqual(visited, [urlA, urlB]);
  assert.deepEqual(subs.map((s) => s.title), ['Series One', 'Series Two']);
});
