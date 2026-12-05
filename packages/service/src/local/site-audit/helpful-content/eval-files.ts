import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type JudgeEval, judgeEvalSchema } from "./agreement";
import { type EvalSet, evalSetSchema } from "./eval-set";
import type { JudgeConfig } from "./judge";

export const EVAL_SET_DIR = fileURLToPath(
	new URL("../../../../../../evals/site-audit/helpful-content/", import.meta.url),
);

const setPath = (dir: string) => join(dir, "set.json");

export const pageHtmlPath = (id: string, dir = EVAL_SET_DIR) => join(dir, "pages", `${id}.html`);

export function readEvalSet(dir = EVAL_SET_DIR): EvalSet {
	return evalSetSchema.parse(JSON.parse(readFileSync(setPath(dir), "utf8")));
}

export function writeEvalSet(set: EvalSet, dir = EVAL_SET_DIR): void {
	writeFileSync(setPath(dir), `${JSON.stringify(evalSetSchema.parse(set), null, "\t")}\n`);
}

const judgeEvalPath = (judge: JudgeConfig, dir: string) =>
	join(dir, "runs", `${judge.model}--${judge.promptVersion}.json`);

/** The saved runs of this judge over the eval set; none when it has never been run. */
export function readJudgeEval(judge: JudgeConfig, dir = EVAL_SET_DIR): JudgeEval {
	const path = judgeEvalPath(judge, dir);
	return existsSync(path) ? judgeEvalSchema.parse(JSON.parse(readFileSync(path, "utf8"))) : { judge, runs: [] };
}

export function writeJudgeEval(saved: JudgeEval, dir = EVAL_SET_DIR): void {
	const path = judgeEvalPath(saved.judge, dir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(judgeEvalSchema.parse(saved), null, "\t")}\n`);
}

export function missingPageFiles(set: EvalSet, dir = EVAL_SET_DIR): string[] {
	return set.pages.filter((page) => !existsSync(pageHtmlPath(page.id, dir))).map((page) => page.id);
}
