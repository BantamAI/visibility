import type { JsonLdBlock, Quoter } from "./markup";
import { LOCAL_BUSINESS_TYPES, ORGANIZATION_TYPES } from "./schema-types";

export interface StructuredDataIssue {
	severity: "error" | "warning";
	message: string;
}

type Node = Record<string, unknown>;

interface Context {
	pageUrl: string;
	siteHost: string;
	/** Every typed node on the page by `@id`, so a reference such as `itemReviewed: {"@id": …}` can be followed. */
	byId: Map<string, Node>;
	visible: VisibleText;
	quoter: Quoter;
	issues: StructuredDataIssue[];
	/** Required properties missing, by type, reported once per type. */
	missing: Map<string, Set<string>>;
}

// A hostile page can nest JSON as deep as it likes; nothing Google reads sits this deep.
const MAX_DEPTH = 24;
const MAX_NODES = 5000;
const AUTHOR_NAME_MAX = 100;

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

function typesOf(node: Node): string[] {
	return asArray(node["@type"])
		.filter((type): type is string => typeof type === "string")
		.map((type) => type.replace(/^(https?:\/\/schema\.org\/|schema:)/i, "").trim());
}

const hasType = (node: Node, types: ReadonlySet<string>) => typesOf(node).find((type) => types.has(type));

function text(value: unknown): string | undefined {
	if (typeof value === "string") return value.trim() || undefined;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return undefined;
}

function nameOf(value: unknown): string | undefined {
	if (isNode(value)) return text(value.name);
	return text(value);
}

/**
 * Visits every object in the parsed blocks, breadth-first, descending only into what `into` returns.
 * Depth and count are capped and the walk keeps its own queue, so hostile markup can't exhaust the stack.
 */
function walk(blocks: JsonLdBlock[], visit: (node: Node) => void, into: (node: Node) => unknown[]) {
	const queue: [unknown, number][] = blocks.flatMap((block) =>
		block.ok ? [[block.value, 0] as [unknown, number]] : [],
	);
	let seen = 0;
	for (let next = queue.shift(); next && seen < MAX_NODES; next = queue.shift()) {
		const [value, depth] = next;
		if (depth > MAX_DEPTH) continue;
		seen++;
		if (Array.isArray(value)) {
			queue.push(...value.map((item): [unknown, number] => [item, depth + 1]));
			continue;
		}
		if (!isNode(value)) continue;
		visit(value);
		queue.push(...into(value).map((child): [unknown, number] => [child, depth + 1]));
	}
}

/** Top-level items: blocks, arrays and `@graph` lists, without descending into properties. */
function topLevel(blocks: JsonLdBlock[]): Node[] {
	const nodes: Node[] = [];
	walk(
		blocks,
		(node) => {
			if (typesOf(node).length > 0) nodes.push(node);
		},
		(node) => (node["@graph"] === undefined ? [] : [node["@graph"]]),
	);
	return nodes;
}

function indexIds(blocks: JsonLdBlock[]): Map<string, Node> {
	const byId = new Map<string, Node>();
	walk(
		blocks,
		(node) => {
			const id = text(node["@id"]);
			if (!id || typesOf(node).length === 0) return;
			// The fullest description of an id wins over a bare reference to it.
			if (Object.keys(node).length > Object.keys(byId.get(id) ?? {}).length) byId.set(id, node);
		},
		(node) => Object.values(node),
	);
	return byId;
}

function resolve(value: unknown, ctx: Context): unknown {
	if (!isNode(value)) return value;
	const id = text(value["@id"]);
	if (!id || Object.keys(value).some((key) => key !== "@id" && key !== "@type")) return value;
	return ctx.byId.get(id) ?? value;
}

function hostOf(url: string, base: string): string | undefined {
	try {
		return new URL(url, base).hostname.toLowerCase().replace(/^www\./, "");
	} catch {
		return undefined;
	}
}

/** On the subject's own site, a business with no URL of its own, or one on this site, is the subject. */
function isOwnBusiness(entity: Node, ctx: Context): boolean {
	const urls = [entity.url, entity["@id"]].flatMap((value) => text(value) ?? []);
	if (urls.length === 0) return true;
	return urls.some((url) => hostOf(url, ctx.pageUrl) === ctx.siteHost);
}

function missing(ctx: Context, type: string, property: string) {
	ctx.missing.set(type, (ctx.missing.get(type) ?? new Set()).add(`\`${property}\``));
}

function listed(items: string[]): string {
	return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function checkLocalBusiness(node: Node, type: string, ctx: Context) {
	if (!text(node.name)) missing(ctx, type, "name");
	const address = resolve(node.address, ctx);
	if (address === undefined) missing(ctx, type, "address");
	else if (!isNode(address)) {
		ctx.issues.push({ severity: "error", message: `${type}'s \`address\` is text, not a PostalAddress.` });
	}
}

function checkBreadcrumbs(node: Node, ctx: Context) {
	const items = asArray(node.itemListElement).filter(isNode);
	if (items.length < 2) {
		ctx.issues.push({
			severity: "error",
			message: "BreadcrumbList needs at least two ListItems in `itemListElement`.",
		});
		return;
	}
	const problems = new Set<string>();
	items.forEach((item, index) => {
		if (!Number.isFinite(Number(text(item.position)))) problems.add("`position`");
		if (!text(item.name) && !nameOf(item.item)) problems.add("`name`");
		const isLast = index === items.length - 1;
		if (!isLast && !text(item.item) && !(isNode(item.item) && (text(item.item["@id"]) || text(item.item.url)))) {
			problems.add("`item`");
		}
	});
	for (const property of problems) {
		ctx.issues.push({
			severity: "error",
			message: `A breadcrumb ListItem is missing ${property}, which Google requires.`,
		});
	}
}

function checkProduct(node: Node, ctx: Context) {
	if (!text(node.name)) missing(ctx, "Product", "name");
	if (node.review === undefined && node.aggregateRating === undefined && node.offers === undefined) {
		ctx.issues.push({
			severity: "error",
			message: "Product needs one of `review`, `aggregateRating` or `offers`, which Google requires.",
		});
	}
}

function checkItemReviewed(node: Node, type: string, ctx: Context) {
	const reviewed = resolve(node.itemReviewed, ctx);
	if (reviewed === undefined) missing(ctx, type, "itemReviewed");
	else if (!nameOf(reviewed)) missing(ctx, type, "itemReviewed.name");
}

function checkReview(node: Node, nested: boolean, ctx: Context) {
	const author = nameOf(resolve(node.author, ctx));
	if (!author) missing(ctx, "Review", "author");
	else if (author.length >= AUTHOR_NAME_MAX) {
		ctx.issues.push({ severity: "error", message: "A Review's author name is 100 characters or longer." });
	}
	if (!nested) checkItemReviewed(node, "Review", ctx);
	const rating = resolve(node.reviewRating, ctx);
	if (rating === undefined) {
		// Google allows a review without a rating when it has both an author and a date.
		if (!text(node.datePublished)) missing(ctx, "Review", "reviewRating");
	} else if (!isNode(rating) || !text(rating.ratingValue)) missing(ctx, "Review", "reviewRating.ratingValue");
}

function checkAggregateRating(node: Node, nested: boolean, ctx: Context) {
	if (!text(node.ratingValue)) missing(ctx, "AggregateRating", "ratingValue");
	if (!text(node.ratingCount) && !text(node.reviewCount)) missing(ctx, "AggregateRating", "ratingCount or reviewCount");
	if (!nested) checkItemReviewed(node, "AggregateRating", ctx);
}

function checkVideo(node: Node, ctx: Context) {
	for (const property of ["name", "thumbnailUrl", "uploadDate"]) {
		if (node[property] === undefined) missing(ctx, "VideoObject", property);
	}
}

const REVIEW = new Set(["Review", "EmployerReview", "CriticReview", "UserReview"]);
const RATING = new Set(["AggregateRating", "EmployerAggregateRating"]);

function selfServing(ctx: Context, type: string) {
	ctx.issues.push({
		severity: "error",
		message: `Review or rating markup about the ${type} that owns this site. Google doesn't show stars for reviews a business controls about itself.`,
	});
}

/** Reviews and ratings nested under a node are validated without `itemReviewed`, which their parent supplies. */
function checkNestedRatings(node: Node, ctx: Context) {
	for (const review of asArray(node.review).map((value) => resolve(value, ctx))) {
		if (isNode(review)) checkReview(review, true, ctx);
	}
	const rating = resolve(node.aggregateRating, ctx);
	if (isNode(rating)) checkAggregateRating(rating, true, ctx);
}

function checkNode(node: Node, ctx: Context) {
	const business = hasType(node, ORGANIZATION_TYPES);
	const local = hasType(node, LOCAL_BUSINESS_TYPES);
	const types = new Set(typesOf(node));
	if (local) checkLocalBusiness(node, local, ctx);
	if (types.has("BreadcrumbList")) checkBreadcrumbs(node, ctx);
	if (types.has("Product")) checkProduct(node, ctx);
	if (types.has("VideoObject")) checkVideo(node, ctx);
	if ([...types].some((type) => REVIEW.has(type))) checkReview(node, false, ctx);
	if ([...types].some((type) => RATING.has(type))) checkAggregateRating(node, false, ctx);
	checkNestedRatings(node, ctx);

	if (business && (node.review !== undefined || node.aggregateRating !== undefined) && isOwnBusiness(node, ctx)) {
		selfServing(ctx, business);
	}
	if ([...types].some((type) => REVIEW.has(type) || RATING.has(type))) {
		const reviewed = resolve(node.itemReviewed, ctx);
		const reviewedBusiness = isNode(reviewed) ? hasType(reviewed, ORGANIZATION_TYPES) : undefined;
		if (isNode(reviewed) && reviewedBusiness && isOwnBusiness(reviewed, ctx)) selfServing(ctx, reviewedBusiness);
	}
	checkVisible(node, local, types, ctx);
}

/** The page's visible text, normalized for matching values that are formatted differently in markup. */
class VisibleText {
	private readonly words: string;
	private readonly digits: string;
	private readonly numbers: string;

	constructor(text: string) {
		this.words = ` ${normalizeWords(text)} `;
		this.digits = text.replace(/\D/g, "");
		this.numbers = text.replace(/(\d),(?=\d{3}\b)/g, "$1");
	}

	hasWords(value: string, maxChars = 60): boolean {
		const normalized = normalizeWords(value).slice(0, maxChars).trim();
		return normalized === "" || this.words.includes(normalized);
	}

	hasPhone(value: string): boolean {
		const digits = value.replace(/\D/g, "");
		if (digits.length < 7) return true;
		return this.digits.includes(digits.length > 10 ? digits.slice(-10) : digits);
	}

	hasNumber(value: string): boolean {
		const number = Number(value.replace(/,/g, ""));
		if (!Number.isFinite(number)) return true;
		const forms = new Set([value.trim(), String(number), number.toFixed(1), number.toLocaleString("en-US")]);
		return [...forms].some((form) =>
			new RegExp(`(^|[^\\d.])${form.replace(/[.,]/g, "\\$&")}(?![\\d]|\\.\\d)`).test(this.numbers),
		);
	}
}

function normalizeWords(value: string): string {
	return value
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function notVisible(ctx: Context, what: string, value: string) {
	ctx.issues.push({
		severity: "warning",
		message: `Marked-up ${what} ${ctx.quoter.quote(value, 60)} isn't in the page's visible text.`,
	});
}

function checkBusinessVisible(node: Node, ctx: Context) {
	const phone = text(node.telephone);
	if (phone && !ctx.visible.hasPhone(phone)) notVisible(ctx, "phone number", phone);
	const address = resolve(node.address, ctx);
	const street = isNode(address) ? text(address.streetAddress) : undefined;
	// The house number and the start of the street name, so "Rd" and "Road" both match.
	const start = street?.split(/\s+/).slice(0, 2).join(" ");
	if (street && start && !ctx.visible.hasWords(start)) notVisible(ctx, "street address", street);
}

function expectVisible(ctx: Context, what: string, value: string | undefined, shown: (value: string) => boolean) {
	if (value && !shown(value)) notVisible(ctx, what, value);
}

function checkReviewsVisible(node: Node, types: Set<string>, ctx: Context) {
	const { visible } = ctx;
	const own = (set: ReadonlySet<string>) => ([...types].some((type) => set.has(type)) ? [node] : []);
	const reviews = [...own(REVIEW), ...asArray(node.review).map((value) => resolve(value, ctx))].filter(isNode);
	for (const review of reviews) {
		expectVisible(ctx, "review", text(review.reviewBody), (body) => visible.hasWords(body, 40));
	}
	const ratings = [...own(RATING), resolve(node.aggregateRating, ctx)].filter(isNode);
	for (const rating of ratings) {
		const count = text(rating.reviewCount) ?? text(rating.ratingCount);
		expectVisible(ctx, "rating", text(rating.ratingValue), (value) => visible.hasNumber(value));
		expectVisible(ctx, "review count", count, (value) => visible.hasNumber(value));
	}
}

const ARTICLE = new Set(["Article", "BlogPosting", "NewsArticle"]);

/** Google's rule is that markup describes what readers see; these are the values most often marked up but not shown. */
function checkVisible(node: Node, local: string | undefined, types: Set<string>, ctx: Context) {
	if (local) checkBusinessVisible(node, ctx);
	const headline = [...types].some((type) => ARTICLE.has(type)) ? text(node.headline) : undefined;
	if (headline && !ctx.visible.hasWords(headline)) notVisible(ctx, "headline", headline);
	const product = types.has("Product") ? text(node.name) : undefined;
	if (product && !ctx.visible.hasWords(product)) notVisible(ctx, "product name", product);
	checkReviewsVisible(node, types, ctx);
}

/**
 * Validates a page's JSON-LD against Google's structured data rules: blocks that don't parse,
 * required properties of the types Google documents, review markup a business controls about
 * itself, and marked-up values readers can't see.
 */
export function structuredDataIssues(
	blocks: JsonLdBlock[],
	page: { url: string; siteHost: string; visibleText: string },
	quoter: Quoter,
): StructuredDataIssue[] {
	const ctx: Context = {
		pageUrl: page.url,
		siteHost: page.siteHost,
		byId: indexIds(blocks),
		visible: new VisibleText(page.visibleText),
		quoter,
		issues: [],
		missing: new Map(),
	};
	blocks.forEach((block, index) => {
		if (block.ok) return;
		ctx.issues.push(
			block.empty
				? { severity: "warning", message: `JSON-LD block ${index + 1} is empty.` }
				: {
						severity: "error",
						message: `JSON-LD block ${index + 1} doesn't parse: ${quoter.quote(block.raw, 60)}`,
					},
		);
	});
	for (const node of topLevel(blocks)) checkNode(node, ctx);
	for (const [type, properties] of ctx.missing) {
		ctx.issues.push({
			severity: "error",
			message: `${type} is missing ${listed([...properties])}, which Google requires.`,
		});
	}
	const seen = new Set<string>();
	return ctx.issues.filter((issue) => !seen.has(issue.message) && seen.add(issue.message));
}
