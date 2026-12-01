import { db } from "@workspace/lib/db/db";
import { brands, organization, promptRuns, prompts } from "@workspace/lib/db/schema";
import type { ModelConfig } from "@workspace/lib/providers";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimScanRun, markScanRunAnswered, startDueScans } from "../grid-scans";
import { DEFAULT_RUN_SCHEDULE, NEAR_ME_TAG, saveRunSchedule } from "../run-planner";
import { gridScanRuns, gridScans, localMentions, runLocations, subjectActions } from "../schema";
import { saveServiceArea } from "../service-areas";
import { withSubject } from "../tenancy";
import { ActionError, deleteAction, markActionDone, updateAction } from "./actions";
import { recheckDueOn, startDueRechecks, subjectsWithDueRechecks } from "./recheck";
import { actionLog } from "./report";

const ORG = "action-log-test-org";
const A = "action-log-test-a";
const B = "action-log-test-b";
const subjects = [A, B];

const owner = createOwnerDb();
const targets: ModelConfig[] = [{ model: "google-ai-mode", provider: "dataforseo", webSearch: true }];
const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

let promptId: string;
let bPromptId: string;
let areaId: string;
let baselineScanId: string;

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Action Log Test", slug: ORG, createdAt: new Date() });
	await owner
		.insert(brands)
		.values(
			subjects.map((id) => ({ id, name: id, website: `https://${id}.example`, organizationId: ORG, enabled: true })),
		);
	[{ id: promptId }] = await owner
		.insert(prompts)
		.values({ brandId: A, value: "emergency plumber near me", tags: [NEAR_ME_TAG] })
		.returning({ id: prompts.id });
	[{ id: bPromptId }] = await owner
		.insert(prompts)
		.values({ brandId: B, value: "drain cleaning near me", tags: [NEAR_ME_TAG] })
		.returning({ id: prompts.id });
	await asA(async () => {
		const area = await saveServiceArea(A, {
			name: "Raleigh",
			centerLat: 35.7796,
			centerLng: -78.6382,
			radiusMeters: 16_000,
			timezone: "America/New_York",
		});
		areaId = area.id;
		await saveRunSchedule(A, { ...DEFAULT_RUN_SCHEDULE, enabled: true, monthlyBudgetUsd: 50 }, targets);
		const started = await startDueScans(A, targets);
		const [scan] = await db
			.select()
			.from(gridScans)
			.where(inArray(gridScans.id, started.scanIds))
			.then((scans) => scans.filter((s) => s.promptId === promptId && s.pointKind === "grid"));
		baselineScanId = scan.id;
		const runs = await db.select().from(gridScanRuns).where(eq(gridScanRuns.scanId, scan.id));
		for (const run of runs) await answer(run.id, false);
	});
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(gridScans).where(inArray(gridScans.subjectId, subjects));
	await owner.delete(subjectActions).where(inArray(subjectActions.subjectId, subjects));
	await owner.delete(promptRuns).where(inArray(promptRuns.brandId, subjects));
	await owner.delete(prompts).where(inArray(prompts.brandId, subjects));
	await owner.delete(brands).where(inArray(brands.id, subjects));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

const asA = <T>(fn: () => Promise<T>) => withSubject(A, fn);

/** Saves an answer for a scan run with its mentions read, naming the subject or not. */
async function answer(scanRunId: string, named: boolean) {
	const claim = await claimScanRun(scanRunId);
	if (!claim) throw new Error(`run ${scanRunId} isn't pending`);
	await db.transaction(async (tx) => {
		const [run] = await tx
			.insert(promptRuns)
			.values({
				promptId: claim.promptId,
				brandId: A,
				model: claim.config.model,
				provider: claim.config.provider,
				version: "test",
				webSearchEnabled: true,
				rawOutput: {},
			})
			.returning({ id: promptRuns.id });
		await tx.insert(runLocations).values({
			runId: run.id,
			subjectId: A,
			pointId: claim.request.location.pointId,
			requestedLocation: claim.request.location,
			locationMethod: "geo_coordinate",
			fidelityTier: "T1",
			localMentionsStamp: "test",
		});
		if (named)
			await tx
				.insert(localMentions)
				.values({ runId: run.id, subjectId: A, counted: true, method: "place_id", confidence: 1 });
		await markScanRunAnswered(tx, claim.id, run.id);
	});
}

const tomorrow = () => isoDay(new Date(Date.now() + DAY_MS));

describe("action log", () => {
	let actionId: string;
	let due: Date;

	it("logs a gap as done with only the subject's own prompts", async () => {
		const action = await asA(() =>
			markActionDone(A, {
				item: { kind: "citation_gap", areaId, domain: "Yelp.com" },
				promptIds: [promptId, bPromptId],
				note: "Claimed the listing",
				doneOn: tomorrow(),
				markedBy: "staff@example.com",
			}),
		);
		expect(action).toMatchObject({ title: "yelp.com", promptIds: [promptId], recheckAfterDays: 14, areaId });
		actionId = action.id;
		due = new Date(`${recheckDueOn(action)}T00:00:00Z`);
	});

	it("refuses an item none of whose prompts are the subject's", async () => {
		await expect(
			asA(() =>
				markActionDone(A, {
					item: { kind: "opportunity", category: "listings", title: "Claim the Angi profile" },
					promptIds: [bPromptId],
					doneOn: isoDay(new Date()),
					markedBy: "staff@example.com",
				}),
			),
		).rejects.toBeInstanceOf(ActionError);
	});

	it("waits for the re-check's day", async () => {
		const early = new Date(due.getTime() - 60_000);
		expect(await subjectsWithDueRechecks(early)).not.toContain(A);
		expect((await asA(() => startDueRechecks(A, early))).actionIds).toEqual([]);
		const [entry] = await asA(() => actionLog(A));
		expect(entry).toMatchObject({ id: actionId, recheckStatus: "waiting", areaName: "Raleigh" });
		expect(entry.comparison.overall.before).toMatchObject({ successes: 0, trials: expect.any(Number) });
		expect(entry.comparison.overall.after.trials).toBe(0);
		expect(entry.comparison.overall.change).toBeNull();
	});

	it("runs the gap's prompt again on the baseline scan's route, points and repeats", async () => {
		expect(await subjectsWithDueRechecks(due)).toContain(A);
		const started = await asA(() => startDueRechecks(A, due));
		expect(started.actionIds).toEqual([actionId]);
		expect(started.scanIds).toHaveLength(1);
		const [baseline] = await asA(() => db.select().from(gridScans).where(eq(gridScans.id, baselineScanId)));
		const [recheck] = await asA(() => db.select().from(gridScans).where(eq(gridScans.id, started.scanIds[0])));
		expect(recheck).toMatchObject({
			actionId,
			areaId,
			promptId,
			model: baseline.model,
			provider: baseline.provider,
			fidelityTier: baseline.fidelityTier,
			pointKind: baseline.pointKind,
			repeats: baseline.repeats,
			pointsPlanned: baseline.pointsPlanned,
			status: "running",
		});
		const pointsOf = async (scanId: string) =>
			(await asA(() => db.select().from(gridScanRuns).where(eq(gridScanRuns.scanId, scanId))))
				.map((run) => `${run.pointId}|${run.repeat}`)
				.sort();
		expect(await pointsOf(recheck.id)).toEqual(await pointsOf(baseline.id));
		expect((await asA(() => startDueRechecks(A, due))).actionIds).toEqual([]);
	});

	it("keeps an action whose re-check has started", async () => {
		await expect(asA(() => deleteAction(A, actionId))).rejects.toBeInstanceOf(ActionError);
		await expect(asA(() => updateAction(A, actionId, { recheckAfterDays: 7 }))).rejects.toBeInstanceOf(ActionError);
		const updated = await asA(() => updateAction(A, actionId, { note: "Claimed and completed the listing" }));
		expect(updated.note).toBe("Claimed and completed the listing");
	});

	it("compares the mention rate before and after, with intervals", async () => {
		const [recheck] = await asA(() => db.select().from(gridScans).where(eq(gridScans.actionId, actionId)));
		const runs = await asA(() => db.select().from(gridScanRuns).where(eq(gridScanRuns.scanId, recheck.id)));
		for (const run of runs) await answer(run.id, true);
		await asA(() =>
			db
				.update(gridScans)
				.set({ status: "complete", completedAt: new Date(), pointsAnswered: 1 })
				.where(eq(gridScans.id, recheck.id)),
		);

		const [entry] = await asA(() => actionLog(A));
		expect(entry.recheckStatus).toBe("complete");
		const { overall, byModel, metric } = entry.comparison;
		expect(metric).toBe("mention_rate");
		expect(overall.before).toMatchObject({ successes: 0, trials: runs.length, rate: 0, low: 0 });
		expect(overall.after).toMatchObject({ successes: runs.length, trials: runs.length, rate: 1, high: 1 });
		expect(overall.before.high).toBeLessThan(overall.after.low ?? 0);
		expect(overall.change).toBe("up");
		expect(byModel.map(({ model }) => model)).toEqual(["google-ai-mode"]);
	});

	it("marks an action whose prompts had no scan before it as having nothing to re-check", async () => {
		const [unscanned] = await owner
			.insert(prompts)
			.values({ brandId: A, value: "tankless water heater installers", tags: [] })
			.returning({ id: prompts.id });
		const action = await asA(() =>
			markActionDone(A, {
				item: { kind: "opportunity", category: "service-pages", title: "Publish a tankless water heater page" },
				promptIds: [unscanned.id],
				doneOn: tomorrow(),
				recheckAfterDays: 1,
				markedBy: "staff@example.com",
			}),
		);
		const started = await asA(() => startDueRechecks(A, new Date(`${recheckDueOn(action)}T00:00:00Z`)));
		expect(started).toMatchObject({ actionIds: [action.id], scanIds: [] });
		const entry = (await asA(() => actionLog(A))).find(({ id }) => id === action.id);
		expect(entry?.recheckStatus).toBe("nothing_to_recheck");
	});

	it("deletes an action whose re-check hasn't started", async () => {
		const action = await asA(() =>
			markActionDone(A, {
				item: { kind: "fact_mismatch", factKind: "phone", claimed: "(919) 555-0100" },
				promptIds: [promptId],
				doneOn: isoDay(new Date()),
				markedBy: "staff@example.com",
			}),
		);
		await asA(() => deleteAction(A, action.id));
		expect((await asA(() => actionLog(A))).map(({ id }) => id)).not.toContain(action.id);
	});

	it("shows a subject only its own actions", async () => {
		expect(await withSubject(B, () => actionLog(B))).toEqual([]);
		expect(await withSubject(B, () => db.select().from(subjectActions))).toEqual([]);
	});
});
