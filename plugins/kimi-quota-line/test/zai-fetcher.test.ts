import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let tmpHome = "";
const prevHome = process.env.KIMI_CODE_HOME;

async function loadFetcher() {
	vi.resetModules();
	return await import("../src/zai-fetcher.js");
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const FAKE_TOKEN = "test-zai-token";
const TOML_KEY = "api_key";

const LITE_LIVE_SHAPE = {
	code: 200,
	msg: "Operation successful",
	success: true,
	data: {
		level: "lite",
		limits: [
			{
				type: "CREDIT_LIMIT",
				unit: 3,
				number: 5,
				usage: 2000,
				currentValue: 124,
				remaining: 1875,
				percentage: 6,
				nextResetTime: 1795927667940,
			},
			{
				type: "CREDIT_LIMIT",
				unit: 6,
				number: 1,
				usage: 10000,
				currentValue: 6848,
				remaining: 3151,
				percentage: 68,
				nextResetTime: 1796112123984,
			},
		],
	},
};

describe("zai-fetcher", () => {
	beforeEach(() => {
		tmpHome = mkdtempSync(join(tmpdir(), "zai-fetcher-test-"));
		writeFileSync(
			join(tmpHome, "config.toml"),
			`[providers.zai-coding-plan]\n${TOML_KEY} = "${FAKE_TOKEN}"\n`,
			"utf-8",
		);
		process.env.KIMI_CODE_HOME = tmpHome;
	});

	afterEach(() => {
		if (prevHome === undefined) {
			delete process.env.KIMI_CODE_HOME;
		} else {
			process.env.KIMI_CODE_HOME = prevHome;
		}
		if (tmpHome) {
			rmSync(tmpHome, { recursive: true, force: true });
			tmpHome = "";
		}
		vi.unstubAllGlobals();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("parses lite-shaped weekly + 5-hour credit windows with ISO resets", async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(LITE_LIVE_SHAPE));
		vi.stubGlobal("fetch", fetchMock);

		const { fetchZaiUsage, getZaiData } = await loadFetcher();
		await fetchZaiUsage();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("https://api.z.ai/api/monitor/usage/quota/limit");
		expect(init.headers).toEqual({
			Authorization: "Bearer test-zai-token",
			Accept: "application/json",
		});

		expect(getZaiData()).toEqual({
			wUsed: 6848,
			wLimit: 10000,
			wResetAt: new Date(1796112123984).toISOString(),
			hUsed: 124,
			hLimit: 2000,
			hResetAt: new Date(1795927667940).toISOString(),
			hRemaining: "",
		});
		expect(getZaiData()?.mUsed).toBeUndefined();
		expect(getZaiData()?.mLimit).toBeUndefined();
		expect(getZaiData()?.mResetAt).toBeUndefined();
	});

	it("returns null without fetching when the provider key is missing", async () => {
		rmSync(join(tmpHome, "config.toml"));
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const { fetchZaiUsage, getZaiData } = await loadFetcher();
		await fetchZaiUsage();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(getZaiData()).toBeNull();
	});

	it("enforces 60s cooldown on HTTP 401 before retrying", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);

		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
			.mockResolvedValueOnce(jsonResponse(LITE_LIVE_SHAPE));
		vi.stubGlobal("fetch", fetchMock);

		const { fetchZaiUsage, getZaiData } = await loadFetcher();

		await fetchZaiUsage();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(getZaiData()).toBeNull();

		vi.advanceTimersByTime(10_000);
		await fetchZaiUsage();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(50_001);
		await fetchZaiUsage();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(getZaiData()?.wUsed).toBe(6848);
	});

	it("cools down on malformed JSON", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);

		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("<html>not json</html>", { status: 200 }))
			.mockResolvedValueOnce(jsonResponse(LITE_LIVE_SHAPE));
		vi.stubGlobal("fetch", fetchMock);

		const { fetchZaiUsage, getZaiData } = await loadFetcher();

		await fetchZaiUsage();
		expect(getZaiData()).toBeNull();

		vi.advanceTimersByTime(60_001);
		await fetchZaiUsage();
		expect(getZaiData()?.wUsed).toBe(6848);
	});

	it("returns null on success:false without caching", async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ code: 500, success: false, msg: "error" }));
		vi.stubGlobal("fetch", fetchMock);

		const { fetchZaiUsage, getZaiData } = await loadFetcher();
		await fetchZaiUsage();

		expect(getZaiData()).toBeNull();
	});

	it("tolerates a weekly-only response and ignores unknown window encodings", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			jsonResponse({
				success: true,
				data: {
					level: "lite",
					limits: [
						{
							type: "CREDIT_LIMIT",
							unit: 6,
							number: 1,
							usage: 10000,
							currentValue: 3000,
							percentage: 30,
							nextResetTime: 1796112123984,
						},
						{ type: "CREDIT_LIMIT", unit: 6, number: 2, usage: 999, currentValue: 1, nextResetTime: 1 },
					],
				},
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const { fetchZaiUsage, getZaiData } = await loadFetcher();
		await fetchZaiUsage();

		const data = getZaiData();
		expect(data).not.toBeNull();
		expect(data?.wUsed).toBe(3000);
		expect(data?.wLimit).toBe(10000);
		expect(data?.hUsed).toBe(0);
		expect(data?.hLimit).toBe(0);
		expect(data?.hResetAt).toBeUndefined();
	});
});
