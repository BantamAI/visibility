import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { getCredential } from "@workspace/lib/secrets";
import type { z } from "zod";

export interface StructuredJudgeRequest<T> {
	model: string;
	/** Sent with a cache breakpoint, so calls that share it within five minutes read it from cache. */
	system: string;
	message: string;
	schema: z.ZodType<T>;
	effort: "low" | "medium" | "high";
	maxTokens: number;
}

export interface StructuredJudgeResponse<T> {
	output: T | null;
	usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number };
	stopReason: string | null;
}

export function anthropicConfigured(): boolean {
	return Boolean(getCredential("ANTHROPIC_API_KEY"));
}

/**
 * One structured-output call to Claude. The output is parsed here rather than by the SDK, so a
 * response that doesn't match the schema still reports what it cost.
 */
export async function anthropicStructuredJudge<T>(
	request: StructuredJudgeRequest<T>,
	client = new Anthropic({ apiKey: getCredential("ANTHROPIC_API_KEY") }),
): Promise<StructuredJudgeResponse<T>> {
	const response = await client.messages.create({
		model: request.model,
		max_tokens: request.maxTokens,
		system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
		messages: [{ role: "user", content: request.message }],
		output_config: { effort: request.effort, format: zodOutputFormat(request.schema) },
	});
	const text = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
	let output: T | null = null;
	try {
		const parsed = request.schema.safeParse(JSON.parse(text));
		if (parsed.success) output = parsed.data;
	} catch {
		// Not JSON: left null for the caller to report.
	}
	return {
		output,
		usage: {
			inputTokens: response.usage.input_tokens,
			outputTokens: response.usage.output_tokens,
			cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
			cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
		},
		stopReason: response.stop_reason,
	};
}
