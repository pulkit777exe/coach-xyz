import { describe, expect, it } from 'vitest'

import {
  NEWS_FEEDS,
  NEWS_SOURCES,
  coachAngle,
  enabledNewsFeeds,
  fetchNews,
  formatNewsTime,
  normalizeNewsSport,
  prioritizeCoachNews,
  parseFeed,
  stripHtml,
  type NewsFeed,
} from '../news'

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Example sport</title>
    <item>
      <title><![CDATA[Arsenal &amp; the press]]></title>
      <link>https://example.com/story-a?utm=1&amp;ref=rss</link>
      <description><![CDATA[<p>Hello <b>world</b> &amp; more.</p>]]></description>
      <pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate>
      <media:content url="https://img.example.com/a.jpg" />
    </item>
    <item>
      <title>Late winner settles it</title>
      <link>https://example.com/story-b</link>
      <description>No image here.</description>
      <pubDate>Sun, 01 Nov 2026 09:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Not a link</title>
      <guid>urn:example:not-a-url</guid>
    </item>
  </channel>
</rss>`

const ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Atom story</title>
    <link rel="alternate" href="https://example.com/atom-story" />
    <summary>A summary.</summary>
    <updated>2026-11-02T11:00:00Z</updated>
  </entry>
</feed>`

const FEED: NewsFeed = {
  id: 'test-feed',
  name: 'Test Sport',
  sport: 'tennis',
  url: 'https://example.com/rss',
  homepage: 'https://example.com',
  licenseStatus: 'approved',
  licenseUrl: 'https://example.com/terms',
  licenseNote: 'Test feed terms allow summary and image display.',
  attribution: 'Source: Test Sport',
  canShowSummary: true,
  canShowImages: true,
}

describe('publisher image rights', () => {
  it('allows separately licensed images only for already approved feeds', () => {
    const approved = { ...FEED, canShowImages: false }
    const pending: NewsFeed = { ...approved, id: 'pending', licenseStatus: 'pending' }
    expect(enabledNewsFeeds([approved, pending], undefined, 'test-feed,pending')).toEqual([
      { ...approved, canShowImages: true },
    ])
    expect(enabledNewsFeeds([approved], undefined, '')[0].canShowImages).toBe(false)
  })
})

describe('parseFeed', () => {
  it('reads RSS items, strips markup and decodes entities', () => {
    const items = parseFeed(RSS, FEED)
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('Arsenal & the press')
    expect(items[0].description).toBe('Hello world & more.')
    expect(items[0].link).toBe('https://example.com/story-a?utm=1&ref=rss')
    expect(items[0].publishedAt).toBe('2026-11-02T10:00:00.000Z')
    expect(items[0].imageUrl).toBe('https://img.example.com/a.jpg')
    expect(items[0].source).toBe('Test Sport')
    expect(items[0].attribution).toBe('Source: Test Sport')
    expect(items[0].sport).toBe('tennis')
    expect(items[0].coachAngle).toContain('constrained practice')
  })

  it('drops summaries and images the licence does not cover', () => {
    const restricted: NewsFeed = {
      ...FEED,
      canShowSummary: false,
      canShowImages: false,
      attribution: 'Provided by Test Sport',
    }
    const [item] = parseFeed(RSS, restricted)
    expect(item.title).toBe('Arsenal & the press')
    expect(item.description).toBe('')
    expect(item.imageUrl).toBeNull()
    expect(item.attribution).toBe('Provided by Test Sport')
  })

  it('drops entries without a usable http(s) link', () => {
    expect(parseFeed(RSS, FEED).map((item) => item.title)).not.toContain('Not a link')
  })

  it('supports Atom entries', () => {
    const [item] = parseFeed(ATOM, FEED)
    expect(item.title).toBe('Atom story')
    expect(item.link).toBe('https://example.com/atom-story')
    expect(item.description).toBe('A summary.')
    expect(item.publishedAt).toBe('2026-11-02T11:00:00.000Z')
  })

  it('respects the per-feed limit', () => {
    expect(parseFeed(RSS, FEED, 1)).toHaveLength(1)
  })
})

describe('stripHtml', () => {
  it('removes scripts, tags and extra whitespace', () => {
    expect(stripHtml('<script>alert(1)</script><p> A &amp; B </p>')).toBe('A & B')
  })

  it('leaves an out-of-range numeric entity as text instead of throwing', () => {
    expect(stripHtml('A &#x110000; B')).toBe('A &#x110000; B')
  })
})

describe('coachAngle', () => {
  it('uses a keyword signal when the headline has one', () => {
    expect(coachAngle('Star ruled out with injury', 'football')).toContain('Load management')
    expect(coachAngle('Club record broken in final', 'football')).toContain('process target')
  })

  it('falls back to a sport-specific cue without inventing article detail', () => {
    const angle = coachAngle('A quiet off-season', 'basketball')
    expect(angle).toContain('closeout')
    expect(angle).not.toContain('off-season')
  })
})

describe('normalizeNewsSport', () => {
  it('accepts known tabs and degrades unknown input to all', () => {
    expect(normalizeNewsSport('football')).toBe('football')
    expect(normalizeNewsSport('FOOTBALL')).toBe('football')
    expect(normalizeNewsSport('curling')).toBe('all')
    expect(normalizeNewsSport(['tennis', 'football'])).toBe('tennis')
    expect(normalizeNewsSport(undefined)).toBe('all')
  })
})

describe('formatNewsTime', () => {
  const now = Date.parse('2026-11-02T12:00:00Z')

  it('uses relative units for recent stories', () => {
    expect(formatNewsTime('2026-11-02T11:55:00Z', now)).toBe('5 minutes ago')
    expect(formatNewsTime('2026-11-02T10:00:00Z', now)).toBe('2 hours ago')
    expect(formatNewsTime('2026-10-30T12:00:00Z', now)).toBe('3 days ago')
  })

  it('falls back for missing or old dates', () => {
    expect(formatNewsTime(null, now)).toBe('Recent')
    expect(formatNewsTime('not-a-date', now)).toBe('Recent')
    expect(formatNewsTime('2026-09-01T12:00:00Z', now)).not.toContain('ago')
  })
})

describe('news source registry', () => {
  it('only enables feeds whose terms are approved', () => {
    expect(NEWS_FEEDS.every((feed) => feed.licenseStatus === 'approved')).toBe(true)
    expect(NEWS_FEEDS.map((feed) => feed.id)).not.toContain('guardian-football')
    expect(NEWS_FEEDS.map((feed) => feed.id)).not.toContain('sky-football')
    expect(NEWS_FEEDS.map((feed) => feed.id)).not.toContain('bbc-football')
  })

  it('has a reviewed source for every non-all sport tab', () => {
    const covered = new Set(NEWS_SOURCES.map((feed) => feed.sport))
    expect(covered).toEqual(
      new Set(['football', 'basketball', 'cricket', 'tennis', 'baseball', 'hockey']),
    )
  })

  it('honours a per-source kill switch without enabling rejected feeds', () => {
    expect(enabledNewsFeeds(NEWS_SOURCES, '').map((feed) => feed.id)).toEqual([])
    expect(enabledNewsFeeds(NEWS_SOURCES, 'espn-nba').map((feed) => feed.id)).toEqual(['espn-nba'])
    expect(
      enabledNewsFeeds(NEWS_SOURCES, 'espn-nba,guardian-football,bbc-football').map(
        (feed) => feed.id,
      ),
    ).toEqual(['espn-nba'])
    expect(enabledNewsFeeds(NEWS_SOURCES, 'not-a-source')).toEqual([])
  })
})

describe('fetchNews', () => {
  it('keeps successful feeds, reports failures and de-duplicates stories', async () => {
    const feedA: NewsFeed = {
      ...FEED,
      id: 'feed-a',
      name: 'Feed A',
      sport: 'football',
      url: 'https://example.com/a.xml',
    }
    const feedB: NewsFeed = {
      ...FEED,
      id: 'feed-b',
      name: 'Feed B',
      sport: 'football',
      url: 'https://example.com/b.xml',
    }
    const feedC: NewsFeed = {
      ...FEED,
      id: 'feed-c',
      name: 'Feed C',
      sport: 'football',
      url: 'https://example.com/c.xml',
    }
    const second = `<rss><channel><item><title>Second source story</title>
      <link>https://example.com/third</link><pubDate>Mon, 02 Nov 2026 12:00:00 GMT</pubDate>
      </item></channel></rss>`
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/a.xml')) return new Response(RSS, { status: 200 })
      if (url.includes('/b.xml')) return new Response(second, { status: 200 })
      throw new Error('network down')
    }) as typeof fetch

    const bundle = await fetchNews('football', {
      fetchImpl,
      limitPerFeed: 10,
      feeds: [feedA, feedB, feedC],
    })
    expect(bundle.failures).toHaveLength(1)
    expect(bundle.failures[0].source).toBe('Feed C')
    expect(bundle.sources.map((feed) => feed.id)).toEqual(['feed-a', 'feed-b', 'feed-c'])
    expect(bundle.articles.map((article) => article.link)).toEqual([
      'https://example.com/third',
      'https://example.com/story-a?utm=1&ref=rss',
      'https://example.com/story-b',
    ])
    expect(bundle.articles.length).toBeLessThanOrEqual(3)
  })

  it('does not call the network when the kill switch disables every source', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response(RSS, { status: 200 })
    }) as typeof fetch

    const bundle = await fetchNews('all', { fetchImpl, killSwitch: '' })
    expect(calls).toBe(0)
    expect(bundle.sources).toEqual([])
    expect(bundle.articles).toEqual([])
    expect(bundle.failures).toEqual([])
  })
})

describe('coach news ranking', () => {
  it('prioritizes matching opponent and team sport, preserving headlines and original order on ties', () => {
    const [example] = parseFeed(RSS, FEED)
    const articles = [
      { ...example, sport: 'basketball' as const, title: 'Arsenal basketball preview' },
      { ...example, sport: 'football' as const, title: 'Training tips' },
      { ...example, sport: 'football' as const, title: 'Arsenal & the press' },
      { ...example, sport: 'tennis' as const, title: 'Tennis news' },
    ]
    expect(
      prioritizeCoachNews(articles, ['Football'], [{ sport: 'football', opponent: 'Arsenal' }]),
    ).toEqual([articles[2], articles[1], articles[0], articles[3]])
  })
})
