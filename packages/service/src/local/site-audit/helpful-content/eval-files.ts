import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type EvalSet, evalSetSchema } from "./eval-set";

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

export function missingPageFiles(set: EvalSet, dir = EVAL_SET_DIR): string[] {
	return set.pages.filter((page) => !existsSync(pageHtmlPath(page.id, dir))).map((page) => page.id);
}
