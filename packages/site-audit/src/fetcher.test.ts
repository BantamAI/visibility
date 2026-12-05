import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Fetcher } from "./fetcher";

let server: http.Server | undefined;

afterEach(async () => {
	await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
	server = undefined;
});

async function serve(): Promise<string> {
	server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<p>ok</p>"));
	await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("Fetcher", () => {
	it("skips requests whose turn comes after fetchUntil, as over budget", async () => {
		const origin = await serve();
		const fetcher = new Fetcher({
			requestLimit: 75,
			delayMs: 1000,
			userAgent: "TestBot/1.0",
			allowPrivateNetwork: true,
			sleep: async () => {},
			fetchUntil: Date.now() + 2500,
		});

		const fetched = [];
		for (const path of ["/a", "/b", "/c", "/d"]) fetched.push(await fetcher.get(`${origin}${path}`));

		expect(fetched.map((f) => f.kind)).toEqual(["response", "response", "response", "skipped"]);
		expect(fetched[3]).toMatchObject({ reason: "budget" });
		expect(fetcher.used).toBe(3);
		expect(fetcher.budgetExhausted).toBe(true);
	});
});
