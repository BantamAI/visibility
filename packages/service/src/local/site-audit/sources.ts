export type SourcePublisher = "google" | "engine" | "standard" | "research";

export interface CheckSource {
	title: string;
	url: string;
	publisher: SourcePublisher;
	/** The day someone last read the page and confirmed it still says what the check relies on (YYYY-MM-DD). */
	verified: string;
}

const source = (title: string, url: string, publisher: SourcePublisher, verified: string): CheckSource => ({
	title,
	url,
	publisher,
	verified,
});

const SEARCH_DOCS = "https://developers.google.com/search/docs";

export const SOURCES = {
	aiOptimizationGuide: source(
		"Google: optimizing for generative AI features in Search",
		`${SEARCH_DOCS}/fundamentals/ai-optimization-guide`,
		"google",
		"2026-12-02",
	),
	aiFeatures: source(
		"Google: AI features and your website",
		`${SEARCH_DOCS}/appearance/ai-features`,
		"google",
		"2026-10-09",
	),
	technicalRequirements: source(
		"Google Search technical requirements",
		`${SEARCH_DOCS}/essentials/technical`,
		"google",
		"2026-12-02",
	),
	spamPolicies: source("Google spam policies", `${SEARCH_DOCS}/essentials/spam-policies`, "google", "2026-12-02"),
	doorwayPolicy: source(
		"Google spam policies: doorway abuse",
		`${SEARCH_DOCS}/essentials/spam-policies#doorways`,
		"google",
		"2026-12-05",
	),
	scaledContentPolicy: source(
		"Google spam policies: scaled content abuse",
		`${SEARCH_DOCS}/essentials/spam-policies#scaled-content`,
		"google",
		"2026-12-05",
	),
	helpfulContent: source(
		"Google: creating helpful, reliable, people-first content",
		`${SEARCH_DOCS}/fundamentals/creating-helpful-content`,
		"google",
		"2026-12-02",
	),
	pageExperience: source(
		"Google: page experience",
		`${SEARCH_DOCS}/appearance/page-experience`,
		"google",
		"2026-12-02",
	),
	localBusinessData: source(
		"Google: local business structured data",
		`${SEARCH_DOCS}/appearance/structured-data/local-business`,
		"google",
		"2026-12-02",
	),
	structuredDataPolicies: source(
		"Google: general structured data guidelines",
		`${SEARCH_DOCS}/appearance/structured-data/sd-policies`,
		"google",
		"2026-12-02",
	),
	reviewSnippet: source(
		"Google: review snippet structured data",
		`${SEARCH_DOCS}/appearance/structured-data/review-snippet`,
		"google",
		"2026-12-02",
	),
	organizationData: source(
		"Google: organization structured data",
		`${SEARCH_DOCS}/appearance/structured-data/organization`,
		"google",
		"2026-10-09",
	),
	articleData: source(
		"Google: article structured data",
		`${SEARCH_DOCS}/appearance/structured-data/article`,
		"google",
		"2026-10-09",
	),
	generativeAiControl: source(
		"Search Console Help: Search generative AI control",
		"https://support.google.com/webmasters/answer/16908024",
		"google",
		"2026-12-02",
	),
	searchConsoleLimits: source(
		"Search Console API usage limits",
		"https://developers.google.com/webmaster-tools/limits",
		"google",
		"2026-12-02",
	),
	robotsMeta: source(
		"Google: robots meta tag, data-nosnippet and X-Robots-Tag",
		`${SEARCH_DOCS}/crawling-indexing/robots-meta-tag`,
		"google",
		"2026-10-09",
	),
	robotsTxt: source(
		"Google: how Google interprets robots.txt",
		`${SEARCH_DOCS}/crawling-indexing/robots/robots_txt`,
		"google",
		"2026-10-09",
	),
	javascriptSeo: source(
		"Google: JavaScript SEO basics",
		`${SEARCH_DOCS}/crawling-indexing/javascript/javascript-seo-basics`,
		"google",
		"2026-10-09",
	),
	duplicateUrls: source(
		"Google: consolidate duplicate URLs",
		`${SEARCH_DOCS}/crawling-indexing/consolidate-duplicate-urls`,
		"google",
		"2026-10-09",
	),
	siteMoves: source(
		"Google: site moves with URL changes",
		`${SEARCH_DOCS}/crawling-indexing/site-move-with-url-changes`,
		"google",
		"2026-10-09",
	),
	buildSitemap: source(
		"Google: build and submit a sitemap",
		`${SEARCH_DOCS}/crawling-indexing/sitemaps/build-sitemap`,
		"google",
		"2026-10-09",
	),
	publicationDates: source(
		"Google: publication dates",
		`${SEARCH_DOCS}/appearance/publication-dates`,
		"google",
		"2026-10-09",
	),
	multiRegionalSites: source(
		"Google: managing multi-regional and multilingual sites",
		`${SEARCH_DOCS}/specialty/international/managing-multi-regional-sites`,
		"google",
		"2026-10-09",
	),
	commonCrawlers: source(
		"Google common crawlers (Google-Extended)",
		`${SEARCH_DOCS}/crawling-indexing/google-common-crawlers`,
		"google",
		"2026-10-09",
	),
	imageSeo: source(
		"Google: image SEO best practices",
		`${SEARCH_DOCS}/appearance/google-images`,
		"google",
		"2026-12-03",
	),
	crawlableLinks: source(
		"Google: SEO link best practices",
		`${SEARCH_DOCS}/crawling-indexing/links-crawlable`,
		"google",
		"2026-12-03",
	),
	titleLinks: source(
		"Google: influencing your title links",
		`${SEARCH_DOCS}/appearance/title-link`,
		"google",
		"2026-12-03",
	),
	snippets: source("Google: control your snippets", `${SEARCH_DOCS}/appearance/snippet`, "google", "2026-12-03"),
	httpStatusCodes: source(
		"Google: how HTTP status codes affect Google's crawlers",
		`${SEARCH_DOCS}/crawling-indexing/http-network-errors`,
		"google",
		"2026-12-03",
	),
	mobileFirstIndexing: source(
		"Google: mobile-first indexing best practices",
		`${SEARCH_DOCS}/crawling-indexing/mobile/mobile-sites-mobile-first-indexing`,
		"google",
		"2026-12-03",
	),
	businessProfileGuidelines: source(
		"Google Business Profile guidelines",
		"https://support.google.com/business/answer/3038177",
		"google",
		"2026-10-09",
	),
	cruxApi: source("Chrome UX Report API", "https://developer.chrome.com/docs/crux/api", "google", "2026-12-02"),
	webVitals: source("web.dev: Web Vitals", "https://web.dev/articles/vitals", "google", "2026-12-02"),
	agentFriendlySites: source(
		"web.dev: build agent-friendly websites",
		"https://web.dev/articles/ai-agent-site-ux",
		"engine",
		"2026-10-09",
	),
	openaiCrawlers: source("OpenAI crawlers", "https://developers.openai.com/api/docs/bots", "engine", "2026-10-09"),
	anthropicCrawlers: source(
		"Anthropic: how site owners can block the crawler",
		"https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler",
		"engine",
		"2026-10-09",
	),
	perplexityCrawlers: source("Perplexity crawlers", "https://docs.perplexity.ai/guides/bots", "engine", "2026-10-09"),
	rfc9309: source(
		"RFC 9309: Robots Exclusion Protocol",
		"https://www.rfc-editor.org/rfc/rfc9309.html",
		"standard",
		"2026-10-09",
	),
	llmsTxt: source("llms.txt proposal", "https://llmstxt.org/", "standard", "2026-10-09"),
	geoPaper: source(
		"Aggarwal et al., GEO: Generative Engine Optimization (KDD 2024)",
		"https://arxiv.org/abs/2311.09735",
		"research",
		"2026-10-09",
	),
	geoSurvey: source(
		"Martinez, a critical survey of generative engine optimization (2023-2026)",
		"https://arxiv.org/abs/2607.14035",
		"research",
		"2026-10-09",
	),
} as const satisfies Record<string, CheckSource>;
