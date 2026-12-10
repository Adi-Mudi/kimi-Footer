import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let tmpHome = "";
const prevHome = process.env.KIMI_CODE_HOME;
const prevEnv1 = process.env.OPENCODE_API_KEY;
const prevEnv2 = process.env.OPENCODE_API_KEY_2;

const TOML_ENV_KEY = "api_key_env";
const KEY_1 = "oc-key-account-1";
const KEY_2 = "oc-key-account-2";

const USAGE_A = {
	usage: {
		rolling: { percent: 5, resetsAt: "2026-12-08T08:00:00.000Z" },
		weekly: { percent: 10, resetsAt: "2026-12-15T08:00:00.000Z" },
		monthly: { percent: 20, resetsAt: "2027-01-01T08:00:00.000Z" },
	},
};

const USAGE_B = {
	usage: {
		rolling: { percent: 12, resetsAt: "2026-12-08T09:00:00.000Z" },
		weekly: { percent: 30, resetsAt: "2026-12-16T08:00:00.000Z" },
	},
};

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

async function loadFetcher() {
	vi.resetModules();
	return await import("../src/opencode-go-fetcher.js");
}

function routeFetcher(): ReturnType<typeof vi.fn> {
	return vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
		const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
		if (auth.endsWith(KEY_1)) return jsonResponse(USAGE_A);
		if (auth.endsWith(KEY_2)) return jsonResponse(USAGE_B);
		return new Response("unauthorized", { status: 401 });
	});
}

describe("opencode-go-fetcher dual account", () => {
	beforeEach(() => {
		tmpHome = mkdtempSync(join(tmpdir(), "oc-go-fetcher-test-"));
		writeFileSync(
			join(tmpHome, "config.toml"),
			[
				`[providers.opencode-go]`,
				`${TOML_ENV_KEY} = "OPENCODE_API_KEY"`,
				``,
				`[providers.opencode-go-2]`,
				`${TOML_ENV_KEY} = "OPENCODE_API_KEY_2"`,
				``,
			].join("\n"),
			"utf-8",
		);
		process.env.KIMI_CODE_HOME = tmpHome;
		process.env.OPENCODE_API_KEY = KEY_1;
		process.env.OPENCODE_API_KEY_2 = KEY_2;
	});

	afterEach(() => {
		if (prevHome === undefined) delete process.env.KIMI_CODE_HOME;
		else process.env.KIMI_CODE_HOME = prevHome;
		if (prevEnv1 === undefined) delete process.env.OPENCODE_API_KEY;
		else process.env.OPENCODE_API_KEY = prevEnv1;
		if (prevEnv2 === undefined) delete process.env.OPENCODE_API_KEY_2;
		else process.env.OPENCODE_API_KEY_2 = prevEnv2;
		if (tmpHome) {
			rmSync(tmpHome, { recursive: true, force: true });
			tmpHome = "";
		}
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("fills both account slots from one fetch cycle with distinct data", async () => {
		const fetchMock = routeFetcher();
		vi.stubGlobal("fetch", fetchMock);

		const { fetchOpenCodeGoUsage, getOpenCodeGoData, getOpenCodeGo2Data } = await loadFetcher();
		await fetchOpenCodeGoUsage();

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(getOpenCodeGoData()).toEqual({
			wUsed: 10,
			wLimit: 100,
			wResetAt: "2026-12-15T08:00:00.000Z",
			hUsed: 5,
			hLimit: 100,
			hResetAt: "2026-12-08T08:00:00.000Z",
			hRemaining: "0.00",
			mUsed: 20,
			mLimit: 100,
			mResetAt: "2027-01-01T08:00:00.000Z",
		});
		expect(getOpenCodeGo2Data()).toEqual({
			wUsed: 30,
			wLimit: 100,
			wResetAt: "2026-12-16T08:00:00.000Z",
			hUsed: 12,
			hLimit: 100,
			hResetAt: "2026-12-08T09:00:00.000Z",
			hRemaining: "0.00",
		});
		expect(getOpenCodeGo2Data()?.mUsed).toBeUndefined();
	});

	it("keeps account 1 data when account 2 key is missing", async () => {
		delete process.env.OPENCODE_API_KEY_2;
		const fetchMock = routeFetcher();
		vi.stubGlobal("fetch", fetchMock);

		const { fetchOpenCodeGoUsage, getOpenCodeGoData, getOpenCodeGo2Data } = await loadFetcher();
		await fetchOpenCodeGoUsage();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(getOpenCodeGoData()?.wUsed).toBe(10);
		expect(getOpenCodeGo2Data()).toBeNull();
	});

	it("nulls one slot on HTTP error without losing the other", async () => {
		const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
			const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
			if (auth.endsWith(KEY_1)) return jsonResponse(USAGE_A);
			return new Response("forbidden", { status: 403 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const { fetchOpenCodeGoUsage, getOpenCodeGoData, getOpenCodeGo2Data } = await loadFetcher();
		await fetchOpenCodeGoUsage();

		expect(getOpenCodeGoData()?.wUsed).toBe(10);
		expect(getOpenCodeGo2Data()).toBeNull();
	});

	it("nulls both slots on network failure", async () => {
		const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
		vi.stubGlobal("fetch", fetchMock);

		const { fetchOpenCodeGoUsage, getOpenCodeGoData, getOpenCodeGo2Data } = await loadFetcher();
		await fetchOpenCodeGoUsage();

		expect(getOpenCodeGoData()).toBeNull();
		expect(getOpenCodeGo2Data()).toBeNull();
	});
});