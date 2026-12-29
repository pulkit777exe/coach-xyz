import { formatDateShort } from './date'

// ── Newsroom data layer ───────────────────────────────────────────────────────
// A small, dependency-free RSS reader for the dashboard. Publisher feeds are
// gated by an explicit licence record: a feed is only fetched when its terms
// have been reviewed and approved for commercial display. The default set is
// intentionally disabled — BBC business use needs permission, ESPN permits only
// unmodified feed content, Sky's terms are unverified, and The Guardian's feeds
// are personal/non-commercial only.
//
// The parser only shows what the licence allows: headline, optional unmodified
// summary, optional image. Anything the feed does not provide (or the licence
// does not cover) stays null rather than being filled in from another article
// or guessed.
//
// "Coach's angle" is deterministic and derived from the HEADLINE only. It is
// labelled that way in the UI: the feed does not give us the article body, so
// claiming the insight came from the full story would be invented provenance.

export const NEWS_SPORTS = [
  'all',
  'football',
  'basketball',
  'cricket',
  'tennis',
  'baseball',
  'hockey',
] as const

export type NewsSport = (typeof NEWS_SPORTS)[number]
export type NewsFeedSport = Exclude<NewsSport, 'all'>

export const NEWS_SPORT_LABEL: Record<NewsSport, string> = {
  all: 'Top stories',
  football: 'Football',
  basketball: 'Basketball',
  cricket: 'Cricket',
  tennis: 'Tennis',
  baseball: 'Baseball',
  hockey: 'Hockey',
}

/** Commercial-display review state for a publisher feed. */
export type NewsLicenseStatus = 'approved' | 'pending' | 'prohibited'

export type NewsFeed = {
  id: string
  name: string
  sport: NewsFeedSport
  url: string
  homepage: string
  /** Only `approved` feeds are fetched and rendered. */
  licenseStatus: NewsLicenseStatus
  /** Link to the reviewed terms, shown in the Newsroom source list. */
  licenseUrl: string
  /** One-line record of what the reviewed terms permit or forbid. */
  licenseNote: string
  /** Attribution wording required when this feed is displayed. */
  attribution: string
  /** Whether the reviewed terms allow showing the feed's summary text. */
  canShowSummary: boolean
  /** Whether the reviewed terms allow showing feed-supplied images. */
  canShowImages: boolean
}

/**
 * The full RSS registry, including sources that are not cleared. Keeping the
 * rejected entries documents the review instead of silently dropping them, and
 * lets the per-source kill switch address every feed by id.
 *
 * Review date: 2026-12-03. Terms change; re-review before changing a status.
 */
export const NEWS_SOURCES: NewsFeed[] = [
  {
    id: 'bbc-football',
    name: 'BBC Sport',
    sport: 'football',
    url: 'https://feeds.bbci.co.uk/sport/football/rss.xml',
    homepage: 'https://www.bbc.co.uk/sport/football',
    licenseStatus: 'pending',
    licenseUrl: 'https://www.bbc.co.uk/usingthebbc/terms-of-use',
    licenseNote: 'Business use of BBC RSS feeds or metadata needs BBC permission.',
    attribution: 'Source: BBC Sport',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'sky-football',
    name: 'Sky Sports',
    sport: 'football',
    url: 'https://www.skysports.com/rss/12040',
    homepage: 'https://www.skysports.com/football',
    licenseStatus: 'prohibited',
    licenseUrl: 'https://www.skysports.com/',
    licenseNote:
      'Sky terms limit site material to personal, non-commercial home use and prohibit automated extraction.',
    attribution: 'Source: Sky Sports',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'espn-football',
    name: 'ESPN',
    sport: 'football',
    url: 'https://www.espn.com/espn/rss/football/news',
    homepage: 'https://www.espn.com/football/',
    licenseStatus: 'approved',
    licenseUrl: 'https://www.espn.com/espn/news/story/_/page/rssinfo',
    licenseNote:
      'ESPN RSS terms allow display of unmodified feed content with ESPN attribution and a link back; no advertising in feed content. Summaries and images are not displayed.',
    attribution: 'Provided by ESPN',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'guardian-football',
    name: 'The Guardian',
    sport: 'football',
    url: 'https://www.theguardian.com/football/rss',
    homepage: 'https://www.theguardian.com/football',
    licenseStatus: 'prohibited',
    licenseUrl: 'https://www.theguardian.com/help/feeds',
    licenseNote: 'Guardian feeds are for personal, non-commercial use only.',
    attribution: 'Source: The Guardian',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'bbc-basketball',
    name: 'BBC Sport',
    sport: 'basketball',
    url: 'https://feeds.bbci.co.uk/sport/basketball/rss.xml',
    homepage: 'https://www.bbc.co.uk/sport/basketball',
    licenseStatus: 'pending',
    licenseUrl: 'https://www.bbc.co.uk/usingthebbc/terms-of-use',
    licenseNote: 'Business use of BBC RSS feeds or metadata needs BBC permission.',
    attribution: 'Source: BBC Sport',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'espn-nba',
    name: 'ESPN',
    sport: 'basketball',
    url: 'https://www.espn.com/espn/rss/nba/news',
    homepage: 'https://www.espn.com/nba/',
    licenseStatus: 'approved',
    licenseUrl: 'https://www.espn.com/espn/news/story/_/page/rssinfo',
    licenseNote:
      'ESPN RSS terms allow display of unmodified feed content with ESPN attribution and a link back; no advertising in feed content. Summaries and images are not displayed.',
    attribution: 'Provided by ESPN',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'espn-cricket',
    name: 'ESPN',
    sport: 'cricket',
    url: 'https://www.espn.com/espn/rss/cricket/news',
    homepage: 'https://www.espn.com/cricket/',
    licenseStatus: 'approved',
    licenseUrl: 'https://www.espn.com/espn/news/story/_/page/rssinfo',
    licenseNote:
      'ESPN RSS terms allow display of unmodified feed content with ESPN attribution and a link back; no advertising in feed content. Summaries and images are not displayed.',
    attribution: 'Provided by ESPN',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'bbc-cricket',
    name: 'BBC Sport',
    sport: 'cricket',
    url: 'https://feeds.bbci.co.uk/sport/cricket/rss.xml',
    homepage: 'https://www.bbc.co.uk/sport/cricket',
    licenseStatus: 'pending',
    licenseUrl: 'https://www.bbc.co.uk/usingthebbc/terms-of-use',
    licenseNote: 'Business use of BBC RSS feeds or metadata needs BBC permission.',
    attribution: 'Source: BBC Sport',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'espn-tennis',
    name: 'ESPN',
    sport: 'tennis',
    url: 'https://www.espn.com/espn/rss/tennis/news',
    homepage: 'https://www.espn.com/tennis/',
    licenseStatus: 'approved',
    licenseUrl: 'https://www.espn.com/espn/news/story/_/page/rssinfo',
    licenseNote:
      'ESPN RSS terms allow display of unmodified feed content with ESPN attribution and a link back; no advertising in feed content. Summaries and images are not displayed.',
    attribution: 'Provided by ESPN',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'bbc-tennis',
    name: 'BBC Sport',
    sport: 'tennis',
    url: 'https://feeds.bbci.co.uk/sport/tennis/rss.xml',
    homepage: 'https://www.bbc.co.uk/sport/tennis',
    licenseStatus: 'pending',
    licenseUrl: 'https://www.bbc.co.uk/usingthebbc/terms-of-use',
    licenseNote: 'Business use of BBC RSS feeds or metadata needs BBC permission.',
    attribution: 'Source: BBC Sport',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'espn-mlb',
    name: 'ESPN',
    sport: 'baseball',
    url: 'https://www.espn.com/espn/rss/mlb/news',
    homepage: 'https://www.espn.com/mlb/',
    licenseStatus: 'approved',
    licenseUrl: 'https://www.espn.com/espn/news/story/_/page/rssinfo',
    licenseNote:
      'ESPN RSS terms allow display of unmodified feed content with ESPN attribution and a link back; no advertising in feed content. Summaries and images are not displayed.',
    attribution: 'Provided by ESPN',
    canShowSummary: false,
    canShowImages: false,
  },
  {
    id: 'espn-nhl',
    name: 'ESPN',
    sport: 'hockey',
    url: 'https://www.espn.com/espn/rss/nhl/news',
    homepage: 'https://www.espn.com/nhl/',
    licenseStatus: 'approved',
    licenseUrl: 'https://www.espn.com/espn/news/story/_/page/rssinfo',
    licenseNote:
      'ESPN RSS terms allow display of unmodified feed content with ESPN attribution and a link back; no advertising in feed content. Summaries and images are not displayed.',
    attribution: 'Provided by ESPN',
    canShowSummary: false,
    canShowImages: false,
  },
]

/** Feeds whose terms have been approved for commercial dashboard display. */
export const NEWS_FEEDS: NewsFeed[] = NEWS_SOURCES.filter(
  (feed) => feed.licenseStatus === 'approved',
)

/**
 * Per-source kill switch. Unset = every approved feed; set = only the listed
 * approved ids (an empty value disables the Newsroom entirely). A kill switch
 * can disable an approved feed but can never enable a pending/prohibited one.
 */
export function enabledNewsFeeds(
  feeds: NewsFeed[] = NEWS_FEEDS,
  rawSwitch: string | undefined = process.env.NEWS_ENABLED_SOURCES,
  imageGrants: string | undefined = process.env.NEWS_LICENSED_IMAGE_SOURCES,
): NewsFeed[] {
  const licensedImages = new Set(
    (imageGrants ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  )
  const approved = feeds
    .filter((feed) => feed.licenseStatus === 'approved')
    .map((feed) => (licensedImages.has(feed.id) ? { ...feed, canShowImages: true } : feed))
  if (rawSwitch === undefined) return approved
  const allowed = new Set(
    rawSwitch
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  )
  return approved.filter((feed) => allowed.has(feed.id))
}

export type NewsArticle = {
  id: string
  title: string
  link: string
  description: string
  publishedAt: string | null
  sourceId: string
  source: string
  /** Publisher-required attribution wording (e.g. "Provided by ESPN"). */
  attribution: string
  sport: NewsFeedSport
  imageUrl: string | null
  coachAngle: string
}

export type NewsFeedFailure = {
  sourceId: string
  source: string
  message: string
}

export type NewsBundle = {
  articles: NewsArticle[]
  failures: NewsFeedFailure[]
  /** Feeds that were attempted; empty means no cleared source for this tab. */
  sources: NewsFeed[]
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const hex = code[1]?.toLowerCase() === 'x'
      const value = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10)
      return Number.isFinite(value) && value >= 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : match
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match
  })
}

export function stripHtml(input: string): string {
  return decodeEntities(
    input
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tagText(block: string, names: string[]): string | null {
  for (const name of names) {
    const pattern = new RegExp(
      `<${escapeRegExp(name)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRegExp(name)}>`,
      'i',
    )
    const found = pattern.exec(block)
    if (found?.[1]) {
      const text = stripHtml(found[1])
      if (text) return text
    }
  }
  return null
}

function tagAttr(block: string, names: string[], attr: string): string | null {
  for (const name of names) {
    const pattern = new RegExp(
      `<${escapeRegExp(name)}\\b[^>]*\\b${escapeRegExp(attr)}=["']([^"']+)["']`,
      'i',
    )
    const found = pattern.exec(block)
    if (found?.[1]) return decodeEntities(found[1]).trim()
  }
  return null
}

function safeHttpUrl(value: string | null): string | null {
  if (!value) return null
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null
  } catch {
    return null
  }
}

function imageFrom(block: string, description: string): string | null {
  const media = safeHttpUrl(tagAttr(block, ['media:content', 'media:thumbnail'], 'url'))
  if (media) return media

  const enclosure = tagAttr(block, ['enclosure'], 'url')
  const enclosureType = tagAttr(block, ['enclosure'], 'type') ?? ''
  if (enclosure && enclosureType.startsWith('image/')) {
    const safe = safeHttpUrl(enclosure)
    if (safe) return safe
  }

  const img =
    /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(block) ??
    /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(description)
  return safeHttpUrl(img?.[1] ? decodeEntities(img[1]) : null)
}

function articleLink(block: string): string | null {
  const text = tagText(block, ['link', 'guid'])
  if (text) {
    const safe = safeHttpUrl(text)
    if (safe) return safe
  }
  const href = tagAttr(block, ['link'], 'href')
  return safeHttpUrl(href)
}

function publishedAt(block: string): string | null {
  const raw = tagText(block, ['pubDate', 'published', 'updated', 'dc:date'])
  if (!raw) return null
  const timestamp = Date.parse(raw)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}

function articleId(link: string, title: string): string {
  return (
    link ||
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  )
}

/**
 * Parse an RSS 2.0 feed, falling back to Atom `<entry>` blocks. Exported so the
 * parser can be tested without network access.
 */
export function parseFeed(xml: string, feed: NewsFeed, limit = 10): NewsArticle[] {
  const blocks = [
    ...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi),
    ...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi),
  ]
  const articles: NewsArticle[] = []
  for (const match of blocks) {
    const block = match[1]
    if (!block) continue
    const title = tagText(block, ['title'])
    const link = articleLink(block)
    if (!title || !link) continue
    // Publisher terms override the feed contents: when the licence does not
    // cover summaries or images they are dropped here, not hidden in the UI.
    const rawDescription = tagText(block, ['description', 'summary', 'content:encoded']) ?? ''
    const summary = feed.canShowSummary ? stripHtml(rawDescription) : ''
    articles.push({
      id: articleId(link, title),
      title,
      link,
      description: summary,
      publishedAt: publishedAt(block),
      sourceId: feed.id,
      source: feed.name,
      attribution: feed.attribution,
      sport: feed.sport,
      imageUrl: feed.canShowImages ? imageFrom(block, rawDescription) : null,
      coachAngle: coachAngle(title, feed.sport),
    })
    if (articles.length >= limit) break
  }
  return articles
}

const COACH_SIGNALS: Array<{ pattern: RegExp; angle: string }> = [
  {
    pattern: /injur|fitness|rehab|return|ruled out|out for|sidelined/i,
    angle:
      'Load management is the session theme. Build the return in small blocks, keep the last set submaximal, and judge the response tomorrow rather than chasing a number today.',
  },
  {
    pattern: /transfer|signing|signs|contract|loan|move to|joins/i,
    angle:
      'A new environment is a role-clarity problem before it is a technique problem. Rehearse the two actions the new system asks for most, and review the clips with the role named.',
  },
  {
    pattern: /sack|sacked|manager|head coach|appointed|interim/i,
    angle:
      'Tactical change rewards players who can re-learn a cue quickly. Pick one automatic action and one read-and-react action, then pressure both in the same drill.',
  },
  {
    pattern: /record|milestone|history|historic|first since/i,
    angle:
      'Use the benchmark as a process target, not an outcome target. Define the repeatable behaviour behind it and track that behaviour for the next three sessions.',
  },
  {
    pattern: /comeback|late win|wins|won|beat|victory|edge|thriller/i,
    angle:
      'Winning under pressure is a rehearsable skill. Finish the next session with scoreboard pressure and a short clock, then review the decision before the execution.',
  },
  {
    pattern: /lose|lost|defeat|slump|struggl|collapse|blow/i,
    angle:
      'Response under adversity is the training target. Keep the next session success criteria small and process-based so one bad outcome does not change the whole plan.',
  },
  {
    pattern: /academy|debut|young|prospect|breakthrough|rising/i,
    angle:
      'Development windows reward repetition and recovery in equal measure. Keep the technical block short, add one competitive constraint, and protect the recovery day.',
  },
  {
    pattern: /tactic|formation|press|defen[cs]e|attack|style|system/i,
    angle:
      'Turn the tactical story into a constrained practice: one team shape, one trigger, one finish. Review whether the first action matched the trigger before judging the result.',
  },
  {
    pattern: /home|away|road|pit|court|stadium/i,
    angle:
      'Home/venue advantage factor in the training plan. Factor the extra crowd energy or travel fatigue into your session warm-up and rotation decisions.',
  },
  {
    pattern: /rest|recovery|back-to-back|load management|ndays off/i,
    angle:
      'Rest cycle dictates the training focus. Prioritize active recovery and mobility work the day after a back-to-back set, then reassess readiness.',
  },
  {
    pattern: /revenge|redemption|pursuit|reset|statement/i,
    angle:
      'Redemptive motivation shapes the game plan. Build the session around the narrative of correcting a prior mistake, then measure the response.',
  },
]

const SPORT_ANGLE: Record<NewsFeedSport, string> = {
  football:
    'Football session cue: rehearse the first touch under pressure, scan before receiving, then make the next decision before the defender recovers.',
  basketball:
    'Basketball session cue: catch, scan the closeout, and make the next decision before the defence recovers. Put it under a short clock.',
  cricket:
    'Cricket session cue: take it to the nets as a scenario — score off the first ball from each bowler, then review shot selection rather than the outcome alone.',
  tennis:
    'Tennis session cue: build the point pattern around the story — serve to the weaker side, then attack the first short ball.',
  baseball:
    'Baseball session cue: hunt one pitch in one zone, and carry the same swing decision from the cage into live BP.',
  hockey:
    'Hockey session cue: rehearse the entry and shot under pressure — one touch to space, then a shot through the first lane.',
}

/**
 * A deterministic training prompt derived from the headline. It is intentionally
 * not an article summary: the feed does not include the body, so the UI labels
 * this as "from the headline".
 */
export function coachAngle(title: string, sport: NewsFeedSport): string {
  const signal = COACH_SIGNALS.find((entry) => entry.pattern.test(title))
  return signal ? signal.angle : SPORT_ANGLE[sport]
}

export function normalizeNewsSport(value: string | string[] | null | undefined): NewsSport {
  const raw = Array.isArray(value) ? value[0] : value
  const key = (raw ?? '').toLowerCase()
  return (NEWS_SPORTS as readonly string[]).includes(key) ? (key as NewsSport) : 'all'
}

function dedupeKey(article: NewsArticle): string {
  const title = article.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return `${article.link}|${title}`
}

/** Fetch the cleared feeds for one tab. Network failures are returned, never thrown. */
export async function fetchNews(
  sport: NewsSport = 'all',
  options: {
    fetchImpl?: typeof fetch
    limitPerFeed?: number
    now?: Date
    /** Test seam: explicit feeds bypass the registry/kill switch. */
    feeds?: NewsFeed[]
    /** Test seam: override the NEWS_ENABLED_SOURCES kill switch. */
    killSwitch?: string
  } = {},
): Promise<NewsBundle> {
  const fetchImpl = options.fetchImpl ?? fetch
  const limitPerFeed = options.limitPerFeed ?? 10
  const cleared = options.feeds ?? enabledNewsFeeds(NEWS_FEEDS, options.killSwitch)
  const feeds = sport === 'all' ? cleared : cleared.filter((feed) => feed.sport === sport)
  const settled = await Promise.allSettled(
    feeds.map(async (feed) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 7000)
      try {
        const init: RequestInit & { next?: { revalidate: number } } = {
          headers: {
            accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
            'user-agent': 'CoachXYZ newsroom (RSS reader)',
          },
          signal: controller.signal,
          next: { revalidate: 900 },
        }
        const response = await fetchImpl(feed.url, init)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return parseFeed(await response.text(), feed, limitPerFeed)
      } finally {
        clearTimeout(timer)
      }
    }),
  )

  const failures: NewsFeedFailure[] = []
  const byKey = new Map<string, NewsArticle>()
  settled.forEach((result, index) => {
    const feed = feeds[index]
    if (!feed) return
    if (result.status === 'rejected') {
      const reason = result.reason instanceof Error ? result.reason.message : 'feed unavailable'
      failures.push({ sourceId: feed.id, source: feed.name, message: reason })
      return
    }
    for (const article of result.value) {
      const key = dedupeKey(article)
      if (!byKey.has(key)) byKey.set(key, article)
    }
  })

  const articles = [...byKey.values()].sort((a, b) => {
    const at = a.publishedAt ? Date.parse(a.publishedAt) : 0
    const bt = b.publishedAt ? Date.parse(b.publishedAt) : 0
    return bt - at
  })
  return { articles, failures, sources: feeds }
}

/**
 * "12 min ago", "3 hr ago", "2 days ago", then a calendar date for older items.
 * Pure arithmetic plus Intl.RelativeTimeFormat, so it does not create another
 * date-formatting path around `lib/date.ts`.
 */
export function formatNewsTime(iso: string | null, now: number = Date.now()): string {
  if (!iso) return 'Recent'
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return 'Recent'
  const diff = then - now
  const minutes = Math.round(diff / 60_000)
  if (Math.abs(minutes) < 1) return 'Just now'
  const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 24) return formatter.format(hours, 'hour')
  const days = Math.round(hours / 24)
  if (Math.abs(days) < 7) return formatter.format(days, 'day')
  return formatDateShort(iso)
}

/** Workspace relevance is a ranking signal; headlines and dates stay intact. */
export function prioritizeCoachNews(
  articles: readonly NewsArticle[],
  teamSports: readonly string[],
  nextOpponents: ReadonlyArray<{ sport: string; opponent: string }>,
): NewsArticle[] {
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, ' ')
  const sports = new Set(teamSports.map(normalize))
  const score = (article: NewsArticle) => {
    const headline = ` ${normalize(article.title)} `
    const fixtureMatch = nextOpponents.some(({ sport, opponent }) => {
      const name = normalize(opponent).trim()
      return name.length >= 3 && sport === article.sport && headline.includes(` ${name} `)
    })
    return Number(sports.has(article.sport)) + (fixtureMatch ? 2 : 0)
  }
  return articles
    .map((article, index) => ({ article, index, relevance: score(article) }))
    .sort((a, b) => b.relevance - a.relevance || a.index - b.index)
    .map(({ article }) => article)
}
