#!/usr/bin/env tsx
/**
 * A local page for labelling the helpful-content eval set by hand. It shows each saved page beside the
 * rubric and writes labels into evals/site-audit/helpful-content/set.json as you go. Label blind: don't
 * look at a judge's verdicts for these pages first.
 *
 * Usage:
 *   cd packages/service
 *   pnpm label:helpful-content [--labeller="Your Name"] [--port=4317]
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { pageHtmlPath, readEvalSet, writeEvalSet } from "../src/local/site-audit/helpful-content/eval-files";
import {
	RUBRIC_GROUP_IDS,
	RUBRIC_GROUPS,
	RUBRIC_LABEL_MEANING,
	RUBRIC_LABELS,
} from "../src/local/site-audit/helpful-content/rubric";

const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.split("=")[1];
const port = Number(arg("port") ?? 4317);
const labeller = arg("labeller") ?? gitUserName();
if (!labeller) {
	console.error('Pass --labeller="Your Name"; git has no user.name to fall back on.');
	process.exit(1);
}

function gitUserName(): string | undefined {
	try {
		return execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim() || undefined;
	} catch {
		return undefined;
	}
}

const labelInput = z.object({
	note: z.string(),
	groups: z.record(z.enum(RUBRIC_GROUP_IDS), z.object({ label: z.enum(RUBRIC_LABELS), note: z.string() })),
});

const today = () => new Date().toLocaleDateString("en-CA");

function send(res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}) {
	res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...headers });
	res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf8");
}

function sendSet(res: ServerResponse) {
	const groups = RUBRIC_GROUPS.map(({ sources: _, ...group }) => group);
	const body = { pages: readEvalSet().pages, groups, meanings: RUBRIC_LABEL_MEANING, labeller };
	send(res, 200, "application/json", JSON.stringify(body));
}

function sendPage(res: ServerResponse, id: string) {
	if (!readEvalSet().pages.some((page) => page.id === id)) return send(res, 404, "text/plain", "No such page");
	// Saved pages are third-party HTML: no scripts, no network, nothing but their markup and text.
	send(res, 200, "text/html; charset=utf-8", readFileSync(pageHtmlPath(id), "utf8"), {
		"Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
	});
}

async function saveLabel(req: IncomingMessage, res: ServerResponse, id: string) {
	const input = labelInput.parse(JSON.parse(await readBody(req)));
	const set = readEvalSet();
	const page = set.pages.find((candidate) => candidate.id === id);
	if (!page) return send(res, 404, "text/plain", "No such page");
	page.label = { labeller, labelledAt: today(), ...input };
	writeEvalSet(set);
	send(res, 200, "application/json", JSON.stringify(page));
}

const server = createServer(async (req, res) => {
	const { pathname } = new URL(req.url ?? "/", "http://localhost");
	const pageId = pathname.match(/^\/page\/([a-z0-9-]+)$/)?.[1];
	const labelId = pathname.match(/^\/api\/label\/([a-z0-9-]+)$/)?.[1];
	try {
		if (req.method === "GET" && pathname === "/") send(res, 200, "text/html; charset=utf-8", APP_HTML);
		else if (req.method === "GET" && pathname === "/api/set") sendSet(res);
		else if (req.method === "GET" && pageId) sendPage(res, pageId);
		else if (req.method === "PUT" && labelId) await saveLabel(req, res, labelId);
		else send(res, 404, "text/plain", "Not found");
	} catch (error) {
		send(res, 400, "text/plain", error instanceof Error ? error.message : String(error));
	}
});

server.listen(port, "127.0.0.1", () => {
	console.log(`Labelling as ${labeller}: http://localhost:${port}`);
});

const APP_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Helpful-Content Labels</title>
<style>
	* { box-sizing: border-box; }
	body { margin: 0; font: 14px/1.45 system-ui, sans-serif; color: #1a1a1a; background: #f6f6f4; height: 100vh; display: flex; flex-direction: column; }
	header { display: flex; gap: 12px; align-items: center; padding: 8px 14px; background: #fff; border-bottom: 1px solid #ddd; }
	header h1 { font-size: 15px; margin: 0 8px 0 0; }
	header .meta { color: #555; }
	header .spacer { flex: 1; }
	main { flex: 1; display: grid; grid-template-columns: minmax(0, 3fr) minmax(380px, 2fr); min-height: 0; }
	iframe { width: 100%; height: 100%; border: 0; background: #fff; }
	form { overflow-y: auto; padding: 14px 18px 80px; border-left: 1px solid #ddd; }
	fieldset { border: 1px solid #ddd; border-radius: 8px; background: #fff; margin: 0 0 12px; padding: 10px 12px; }
	legend { font-weight: 600; padding: 0 4px; }
	details { margin: 2px 0 8px; color: #333; }
	summary { cursor: pointer; color: #555; }
	details ul { margin: 6px 0; padding-left: 18px; }
	details li { margin: 3px 0; }
	.warning-signs { color: #7a3d00; }
	.labels { display: flex; gap: 6px; margin: 6px 0; }
	.labels label { flex: 1; text-align: center; padding: 5px; border: 1px solid #ccc; border-radius: 6px; cursor: pointer; }
	.labels input { position: absolute; opacity: 0; }
	.labels label:has(input:checked)[data-label=pass] { background: #dff3e3; border-color: #2e7d32; }
	.labels label:has(input:checked)[data-label=warn] { background: #fff1d6; border-color: #b26a00; }
	.labels label:has(input:checked)[data-label=fail] { background: #fde2e1; border-color: #c62828; }
	textarea { width: 100%; min-height: 44px; font: inherit; padding: 6px; border: 1px solid #ccc; border-radius: 6px; resize: vertical; }
	textarea.invalid { border-color: #c62828; background: #fff6f6; }
	.guide { font-size: 13px; color: #444; background: #fff; border: 1px solid #ddd; border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; }
	.guide p { margin: 4px 0; }
	.actions { position: fixed; bottom: 0; right: 0; width: 40%; min-width: 380px; padding: 10px 18px; background: #fff; border-top: 1px solid #ddd; display: flex; gap: 8px; align-items: center; }
	button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid #bbb; background: #fff; cursor: pointer; }
	button.primary { background: #1a1a1a; color: #fff; border-color: #1a1a1a; }
	#status { color: #555; }
	select { font: inherit; padding: 4px; }
</style>
</head>
<body>
<header>
	<h1>Helpful-Content Labels</h1>
	<select id="picker" aria-label="Page"></select>
	<span class="meta" id="meta"></span>
	<span class="spacer"></span>
	<span class="meta" id="progress"></span>
</header>
<main>
	<iframe id="frame" sandbox title="Saved page"></iframe>
	<form id="form">
		<div class="guide" id="guide"></div>
		<div id="groups"></div>
		<fieldset>
			<legend>Page Note</legend>
			<textarea id="page-note" placeholder="What you looked at and anything odd about the page (required)"></textarea>
		</fieldset>
		<div class="actions">
			<button type="button" id="prev">Previous</button>
			<button type="submit" class="primary">Save and Next</button>
			<span id="status"></span>
		</div>
	</form>
</main>
<script>
let state, index = 0;
const $ = (id) => document.getElementById(id);
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function load() {
	state = await (await fetch("/api/set")).json();
	const first = state.pages.findIndex((page) => !page.label);
	index = first === -1 ? 0 : first;
	$("guide").innerHTML =
		"<p>Judge the main content as a customer would, against each group's questions. Judge the page for what it is: a byline is expected on a blog post, not on a homepage.</p>" +
		Object.entries(state.meanings).map(([label, meaning]) => "<p><b>" + label + "</b>: " + esc(meaning) + "</p>").join("") +
		"<p>Names, phones and addresses are replaced and images don't load; judge what's left. Shortcut: Ctrl+Enter saves.</p>";
	$("groups").innerHTML = state.groups.map((group) =>
		'<fieldset data-group="' + group.id + '"><legend>' + esc(group.title) + "</legend>" +
		"<details open><summary>Questions</summary><ul>" + group.questions.map((q) => "<li>" + esc(q) + "</li>").join("") + "</ul>" +
		(group.warningSigns ? '<div class="warning-signs">Warning signs:<ul>' + group.warningSigns.map((q) => "<li>" + esc(q) + "</li>").join("") + "</ul></div>" : "") +
		"</details>" +
		'<div class="labels">' + ["pass", "warn", "fail"].map((label) =>
			'<label data-label="' + label + '"><input type="radio" name="' + group.id + '" value="' + label + '">' + label[0].toUpperCase() + label.slice(1) + "</label>").join("") + "</div>" +
		'<textarea data-note placeholder="Why (required for Warn or Fail)"></textarea></fieldset>').join("");
	render();
}

function render() {
	const page = state.pages[index];
	$("picker").innerHTML = state.pages.map((p, i) =>
		'<option value="' + i + '"' + (i === index ? " selected" : "") + ">" + (p.label ? "✓ " : "· ") + p.id + "</option>").join("");
	$("meta").textContent = page.kind + " page · " + page.trade + " · saved " + page.capturedAt;
	$("progress").textContent = state.pages.filter((p) => p.label).length + " of " + state.pages.length + " labelled";
	$("frame").src = "/page/" + page.id;
	for (const fieldset of document.querySelectorAll("[data-group]")) {
		const saved = page.label && page.label.groups[fieldset.dataset.group];
		for (const input of fieldset.querySelectorAll("input")) input.checked = !!saved && saved.label === input.value;
		fieldset.querySelector("textarea").value = saved ? saved.note : "";
	}
	$("page-note").value = page.label ? page.label.note : "";
	for (const area of document.querySelectorAll("textarea")) area.classList.remove("invalid");
	$("status").textContent = page.label ? "Labelled " + page.label.labelledAt + " by " + page.label.labeller : "";
	$("form").scrollTop = 0;
}

async function save(event) {
	event.preventDefault();
	const groups = {};
	let firstProblem;
	for (const fieldset of document.querySelectorAll("[data-group]")) {
		const checked = fieldset.querySelector("input:checked");
		const note = fieldset.querySelector("textarea");
		const missing = !checked || (checked.value !== "pass" && !note.value.trim());
		note.classList.toggle("invalid", missing);
		if (missing) { firstProblem ??= fieldset; continue; }
		groups[fieldset.dataset.group] = { label: checked.value, note: note.value.trim() };
	}
	const pageNote = $("page-note");
	pageNote.classList.toggle("invalid", !pageNote.value.trim());
	if (!pageNote.value.trim()) firstProblem ??= pageNote;
	if (firstProblem) {
		$("status").textContent = "Pick a label for every group, and say why for Warn, Fail and the page.";
		firstProblem.scrollIntoView({ behavior: "smooth", block: "center" });
		return;
	}
	const response = await fetch("/api/label/" + state.pages[index].id, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ note: pageNote.value.trim(), groups }),
	});
	if (!response.ok) { $("status").textContent = "Not saved: " + (await response.text()); return; }
	state.pages[index] = await response.json();
	const next = state.pages.findIndex((page, i) => i > index && !page.label);
	const anyLeft = state.pages.findIndex((page) => !page.label);
	index = next !== -1 ? next : anyLeft !== -1 ? anyLeft : Math.min(index + 1, state.pages.length - 1);
	render();
}

$("form").addEventListener("submit", save);
$("prev").addEventListener("click", () => { index = Math.max(0, index - 1); render(); });
$("picker").addEventListener("change", (event) => { index = Number(event.target.value); render(); });
document.addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save(event); });
load();
</script>
</body>
</html>`;
