import { type CheckSource, SOURCES } from "../sources";

export const RUBRIC_GROUP_IDS = ["content-quality", "expertise", "people-first", "who-how-why", "organization"] as const;
export type RubricGroupId = (typeof RUBRIC_GROUP_IDS)[number];

export const RUBRIC_LABELS = ["pass", "warn", "fail"] as const;
export type RubricLabel = (typeof RUBRIC_LABELS)[number];

export interface RubricGroup {
	id: RubricGroupId;
	title: string;
	/** The catalog check this group's verdict feeds. */
	check: "helpful-content" | "content-organization";
	/**
	 * Google's self-assessment questions, turned from the site owner's point of view to a reader's, so the
	 * judge and the people labelling for it read the same ones. Questions a reader can't answer from the
	 * page alone (comparing search results, researching the site's reputation, site-wide publishing habits)
	 * are left out.
	 */
	questions: readonly string[];
	/** Questions where "yes" is a warning sign rather than a good one. */
	warningSigns?: readonly string[];
	sources: readonly CheckSource[];
}

export const RUBRIC_LABEL_MEANING: Record<RubricLabel, string> = {
	pass: "The page answers this group's questions well. Nothing worth fixing.",
	warn: "Partly. There is a real gap that a fix would close, but the page still serves its reader.",
	fail: "The page clearly falls short of this group's questions.",
};

export const RUBRIC_GROUPS: readonly RubricGroup[] = [
	{
		id: "content-quality",
		title: "Content and Quality",
		check: "helpful-content",
		questions: [
			"Does the content provide original information, reporting, research, or analysis?",
			"Does the content provide a substantial, complete, or comprehensive description of the topic?",
			"Does the content provide insightful analysis or interesting information that is beyond the obvious?",
			"If the content draws on other sources, does it avoid simply copying or rewriting those sources, and instead provide substantial additional value and originality?",
			"Does the main heading or page title provide a descriptive, helpful summary of the content?",
			"Does the main heading or page title avoid exaggerating or being shocking in nature?",
			"Is this the sort of page you'd want to bookmark, share with a friend, or recommend?",
			"Does the content have any spelling or stylistic issues?",
			"Is the content produced well, or does it appear sloppy or hastily produced?",
			"Is the content mass-produced by or outsourced to a large number of creators, or spread across a large network of sites, so that individual pages or sites don't get as much attention or care?",
		],
		sources: [SOURCES.helpfulContent],
	},
	{
		id: "expertise",
		title: "Expertise",
		check: "helpful-content",
		questions: [
			"Does the content present information in a way that makes you want to trust it, such as clear sourcing, evidence of the expertise involved, background about the author or the site that publishes it, such as through links to an author page or a site's About page?",
			"Is this content written or reviewed by an expert or enthusiast who demonstrably knows the topic well?",
			"Does the content have any easily-verified factual errors?",
		],
		sources: [SOURCES.helpfulContent],
	},
	{
		id: "people-first",
		title: "People-First",
		check: "helpful-content",
		questions: [
			"Would the business's existing or intended audience find the content useful if they came directly to the site?",
			"Does the content clearly demonstrate first-hand expertise and a depth of knowledge (for example, expertise that comes from having actually used a product or service, or visiting a place)?",
			"After reading the content, will someone leave feeling they've learned enough about a topic to help achieve their goal?",
			"Will someone reading the content leave feeling like they've had a satisfying experience?",
		],
		warningSigns: [
			"Is the content primarily made to attract visits from search engines?",
			"Is it mainly summarizing what others have to say without adding much value?",
			"Does the content leave readers feeling like they need to search again to get better information from other sources?",
			"Does it read as written to a particular word count?",
			"Does it promise to answer a question that actually has no answer?",
		],
		sources: [SOURCES.helpfulContent],
	},
	{
		id: "who-how-why",
		title: "Who, How and Why",
		check: "helpful-content",
		questions: [
			"Is it self-evident to visitors who authored the content?",
			"Does the page carry a byline, where one might be expected?",
			"Does the byline lead to further information about the author, giving background about them and the areas they write about?",
			"If automation substantially generated the content, is that self-evident to visitors, through disclosures or in other ways?",
			"Was the content created primarily to help people, rather than to attract search engine visits?",
		],
		warningSigns: [
			"Is the authorship deceptive, such as made-up names, AI-generated headshots or false credentials?",
		],
		sources: [SOURCES.helpfulContent],
	},
	{
		id: "organization",
		title: "Organization",
		check: "content-organization",
		questions: [
			"Is the content well written and easy to follow?",
			"Is it organized by paragraphs and sections, with headings that provide a clear structure to navigate?",
			"Is the main content easy to tell apart from other elements on the page?",
			"Does the main heading or page title provide a descriptive, helpful summary of the content?",
		],
		sources: [SOURCES.aiOptimizationGuide, SOURCES.helpfulContent],
	},
];
