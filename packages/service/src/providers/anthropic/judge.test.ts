import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { anthropicStructuredJudge } from "./judge";

const recorded = JSON.parse(readFileSync(new URL("./__fixtures__/judge-message.json", import.meta.url), "utf8"));

function fakeClient(message: unknown) {
	const sent: Record<string, unknown>[] = [];
	const client = {
		messages: {
			create: async (body: Record<string, unknown>) => {
				sent.push(body);
				return message;
			},
		},
	} as unknown as Anthropic;
	return { client, sent };
}

const verdict = z.object({ label: z.enum(["pass", "warn", "fail"]) }).passthrough();
const schema = z.object({ "who-how-why": verdict, organization: verdict }).passthrough();

const request = {
	model: "claude-sonnet-5-5",
	system: "Rubric",
	message: "Page",
	schema,
	effort: "medium" as const,
	maxTokens: 16_000,
};

describe("anthropicStructuredJudge", () => {
	it("parses a recorded structured response and reports its token usage", async () => {
		const { client, sent } = fakeClient(recorded);

		const response = await anthropicStructuredJudge(request, client);

		expect(response.output?.["who-how-why"].label).toBe("pass");
		expect(response.stopReason).toBe("end_turn");
		expect(response.usage).toEqual({
			inputTokens: recorded.usage.input_tokens,
			outputTokens: recorded.usage.output_tokens,
			cacheWriteTokens: recorded.usage.cache_creation_input_tokens,
			cacheReadTokens: recorded.usage.cache_read_input_tokens,
		});
		expect(sent[0]?.system).toEqual([{ type: "text", text: "Rubric", cache_control: { type: "ephemeral" } }]);
	});

	it("still reports usage when the text isn't the expected JSON", async () => {
		const { client } = fakeClient({ ...recorded, content: [{ type: "text", text: "Sorry, no." }] });

		const response = await anthropicStructuredJudge(request, client);

		expect(response.output).toBeNull();
		expect(response.usage.outputTokens).toBe(recorded.usage.output_tokens);
	});
});
