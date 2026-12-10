import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let tmpHome = "";
const prevHome = process.env.KIMI_CODE_HOME;

async function loadFetcher() {
	vi.resetModules();
	return await import("../src/commandcode-fetcher.js");
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const FAKE_KEY = "test-commandcode-key";
const TOML_KEY = "api_key";

const WHOAMI = { success: true, user: { id: "u1", userName: "tester" }, org: null };
const CREDITS = {
	credits: { belowThreshold: false, monthlyCredits: 69.9, purchasedCredits: 0, freeCredits: 0 },
	windowLimits: {
		limited: true,
		fiveHour: { used: 0.097, cap: 14, exceeded: false, resetAt: 1796918028368 },
		weekly: { used: 0.097, cap: 35, exceeded: false, resetAt: 1797504828368 },
	},
};
const SUBS = {
	success: true,
	data: {
		planId: "individual-goat",
		status: "active",
		currentPeriodStart: "2026-12-10T10:51:06.000Z",
		currentPeriodEnd: "2027-01-10T10:51:06.000Z",
	},
};
const SUMMARY = { totalCount: 30, totalCost: 0.089, totalMonthlyCredits: 0.089, totalCredits: 0.089 };

function mockAll(parts: { whoami?: unknown; credits?: unknown; subs?: unknown; summary?: unknown }) {
	const fetchMock = vi.fn(async (input: string | URL | Request) => {
		const url = String(input);
		if (url.includes("/alpha/whoami")) return jsonResponse(parts.whoami ?? WHOAMI);
		if (url.includes("/alpha/billing/credits")) return jsonResponse(parts.credits ?? CREDITS);
		if (url.includes("/alpha/billing/subscriptions")) return jsonResponse(parts.subs ?? SUBS);
		if (url.includes("/alpha/usage/summary")) return jsonResponse(parts.summary ?? SUMMARY);
		return new Response("not found", { status: 404 });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

describe("commandcode-fetcher", () => {
	beforeEach(() => {
		tmpHome = mkdtempSync(join(tmpdir(), "commandcode-fetcher-test-"));
		writeFileSync(
			join(tmpHome, "config.toml"),
			`[providers.commandcode]\n${TOML_KEY} = "${FAKE_KEY}"\n`,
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

	it("maps whoami + credits + subscriptions + summary into QuotaData", async () => {
		const fetchMock = mockAll({});

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		expect(fetchMock).toHaveBeenCalledTimes(4);
		const urls = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(urls[0]).toBe("https://api.commandcode.ai/alpha/whoami");
		expect(urls[1]).toBe("https://api.commandcode.ai/alpha/billing/credits");
		expect(urls[2]).toBe("https://api.commandcode.ai/alpha/billing/subscriptions");
		expect(urls[3]).toContain("https://api.commandcode.ai/alpha/usage/summary?since=2026-12-10T10%3A51%3A06.000Z");
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(init.headers).toEqual({
			Authorization: "Bearer test-commandcode-key",
			Accept: "application/json",
		});

		expect(getCommandCodeData()).toEqual({
			wUsed: 0.097,
			wLimit: 35,
			wResetAt: new Date(1797504828368).toISOString(),
			hUsed: 0.097,
			hLimit: 14,
			hResetAt: new Date(1796918028368).toISOString(),
			hRemaining: "",
			mUsed: 0.089,
			mLimit: 0.089 + 69.9,
			mResetAt: "2027-01-10T10:51:06.000Z",
		});
	});

	it("passes orgId from whoami when an org account is present", async () => {
		const fetchMock = mockAll({
			whoami: { success: true, user: { id: "u1" }, org: { id: "org_42" } },
		});

		const { fetchCommandCodeUsage } = await loadFetcher();
		await fetchCommandCodeUsage();

		const urls = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(urls[1]).toContain("orgId=org_42");
		expect(urls[2]).toContain("orgId=org_42");
		expect(urls[3]).toContain("orgId=org_42");
	});

	it("returns null without fetching when the provider key is missing", async () => {
		rmSync(join(tmpHome, "config.toml"));
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(getCommandCodeData()).toBeNull();
	});

	it("enforces 60s cooldown on HTTP 401 before retrying", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);

		const fetchMock = vi.fn().mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
		vi.stubGlobal("fetch", fetchMock);

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();

		await fetchCommandCodeUsage();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(getCommandCodeData()).toBeNull();

		vi.advanceTimersByTime(10_000);
		await fetchCommandCodeUsage();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(50_001);
		mockAll({});
		await fetchCommandCodeUsage();
		expect(getCommandCodeData()).not.toBeNull();
	});

	it("omits monthly metrics when summary is missing", async () => {
		mockAll({ summary: { totalCount: 0 } });

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		const data = getCommandCodeData();
		expect(data).not.toBeNull();
		expect(data?.mUsed).toBeUndefined();
		expect(data?.mLimit).toBeUndefined();
		expect(data?.mResetAt).toBeUndefined();
		expect(data?.wLimit).toBe(35);
		expect(data?.hLimit).toBe(14);
	});

	it("hides window segments when credits lack windowLimits but keeps monthly", async () => {
		mockAll({ credits: { credits: { monthlyCredits: 10 } } });

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		const data = getCommandCodeData();
		expect(data).not.toBeNull();
		expect(data?.wLimit).toBe(0);
		expect(data?.hLimit).toBe(0);
		expect(data?.mUsed).toBe(0.089);
		expect(data?.mLimit).toBe(10.089);
	});

	it("returns null when every section is unrecognized", async () => {
		mockAll({ credits: {}, subs: {}, summary: {} });

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		expect(getCommandCodeData()).toBeNull();
	});

	it("returns null when whoami fails", async () => {
		mockAll({ whoami: { error: "nope" } });

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		expect(getCommandCodeData()).toBeNull();
	});

	it("returns null on network throw", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNRESET")));

		const { fetchCommandCodeUsage, getCommandCodeData } = await loadFetcher();
		await fetchCommandCodeUsage();

		expect(getCommandCodeData()).toBeNull();
	});

	it("detects commandcode models", async () => {
		const { isCommandCodeModel } = await loadFetcher();
		expect(isCommandCodeModel("commandcode/deepseek-v4-pro")).toBe(true);
		expect(isCommandCodeModel("managed:commandcode/kimi-k3")).toBe(true);
		expect(isCommandCodeModel("CommandCode/GLM-5.3")).toBe(true);
		expect(isCommandCodeModel("kimi-code/k3")).toBe(false);
		expect(isCommandCodeModel("openrouter/foo")).toBe(false);
		expect(isCommandCodeModel(undefined)).toBe(false);
	});
});
