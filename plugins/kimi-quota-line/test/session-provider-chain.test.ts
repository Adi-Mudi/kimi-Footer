import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRightZone } from "../bin/render-row1.js";
import { resolveForSession } from "../src/model-detect.js";
import type { QuotaCache, WireTruthEntry } from "../src/types.js";

let home = "";
const prevHome = process.env.KIMI_CODE_HOME;

const SID_A = "session_11111111-2222-4333-8444-555555555555";
const SID_B = "session_66666666-7777-4888-9999-aaaaaaaaaaaa";

const PROFILE_A = JSON.stringify({
	type: "profile.bind",
	agentId: "main",
	modelAlias: "opencode-go/mimo-v2.6-flash",
	thinkingEffort: "high",
	systemPrompt: "x",
});

const PROFILE_B = JSON.stringify({
	type: "profile.bind",
	agentId: "main",
	modelAlias: "opencode-go-2/mimo-v2.6-flash",
	thinkingEffort: "high",
	systemPrompt: "x",
});

function makeSession(sessionId: string, aliasLine: string): { mtimeMs: number; size: number } {
	const dir = join(home, "sessions", `wd_${sessionId.slice(8, 14)}`, sessionId);
	mkdirSync(join(dir, "agents", "main"), { recursive: true });
	const wirePath = join(dir, "agents", "main", "wire.jsonl");
	writeFileSync(wirePath, aliasLine, "utf-8");
	const st = statSync(wirePath);
	return { mtimeMs: st.mtimeMs, size: st.size };
}

function wireEntry(
	provider: string | null,
	alias: string | null,
	stat?: { mtimeMs: number; size: number },
): WireTruthEntry {
	return {
		provider,
		alias,
		mtimeMs: stat?.mtimeMs ?? 0,
		sizeBytes: stat?.size ?? 0,
		checkedAt: Date.now(),
	};
}

function baseCache(wire: Record<string, WireTruthEntry>): QuotaCache {
	return {
		ts: Date.now(),
		model: null,
		kimi: null,
		minimax: null,
		openrouter: null,
		openrouter2: null,
		opencodeGo: {
			wUsed: 7,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 3,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		},
		opencodeGo2: {
			wUsed: 11,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 4,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		},
		cline: null,
		zai: null,
		sessions: {},
		wire,
	};
}

const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("session provider chain (wire truth)", () => {
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "wire-chain-test-"));
		mkdirSync(join(home, "sessions"), { recursive: true });
		process.env.KIMI_CODE_HOME = home;
	});

	afterEach(() => {
		if (prevHome === undefined) delete process.env.KIMI_CODE_HOME;
		else process.env.KIMI_CODE_HOME = prevHome;
		if (home) {
			rmSync(home, { recursive: true, force: true });
			home = "";
		}
	});

	it("wire truth beats a polluted session entry for a bare display name", () => {
		const stat = makeSession(SID_A, PROFILE_B);
		const cache = baseCache({ [SID_A]: wireEntry("opencode-go-2", "opencode-go-2/mimo-v2.6-flash", stat) });
		cache.sessions = {
			[SID_A]: { model: "opencode-go/mimo-v2.6-flash", provider: "opencode-go", updatedAt: Date.now() },
		};
		expect(resolveForSession("mimo-v2.6-flash", cache, SID_A)).toBe("opencode-go-2");
	});

	it("resolves live from the wire stream even without a cached record", () => {
		makeSession(SID_A, PROFILE_B);
		const cache = baseCache({ [SID_A]: wireEntry(null, null) });
		expect(resolveForSession("mimo-v2.6-flash", cache, SID_A)).toBe("opencode-go-2");
	});

	it("falls back to the session cache when the wire file is absent", () => {
		const cache = baseCache({ [SID_A]: wireEntry("opencode-go", "opencode-go/mimo-v2.6-flash") });
		cache.sessions = {
			[SID_A]: { model: "opencode-go/mimo-v2.6-flash", provider: "opencode-go", updatedAt: Date.now() },
		};
		expect(resolveForSession("mimo-v2.6-flash", cache, SID_A)).toBe("opencode-go");
	});

	it("explicit payload provider prefix still wins over wire truth", () => {
		makeSession(SID_A, PROFILE_B);
		const cache = baseCache({ [SID_A]: wireEntry("opencode-go-2", "opencode-go-2/mimo-v2.6-flash") });
		expect(resolveForSession("opencode-go/mimo-v2.6-flash", cache, SID_A)).toBe("opencode-go");
	});

	it("two identical display names resolve to their own accounts per session", () => {
		const statA = makeSession(SID_A, PROFILE_A);
		const statB = makeSession(SID_B, PROFILE_B);
		const cache = baseCache({
			[SID_A]: wireEntry("opencode-go", "opencode-go/mimo-v2.6-flash", statA),
			[SID_B]: wireEntry("opencode-go-2", "opencode-go-2/mimo-v2.6-flash", statB),
		});
		const lineA = strip(buildRightZone("mimo-v2.6-flash", cache, true, 0, SID_A) ?? "");
		const lineB = strip(buildRightZone("mimo-v2.6-flash", cache, true, 0, SID_B) ?? "");
		expect(lineA).toMatch(/^OPC-G {2}mimo-v2\.6-flash {2}W:7%/);
		expect(lineB).toMatch(/^OPC-G2 {2}mimo-v2\.6-flash {2}W:11%/);
		expect(lineA).not.toContain("OPC-G2");
		expect(lineB).not.toContain("OPC-G ");
	});

	it("inactive wire layer (cache without wire map) keeps legacy behavior", () => {
		const cache = baseCache({});
		delete (cache as Partial<QuotaCache>).wire;
		cache.sessions = {
			[SID_A]: { model: "opencode-go/mimo-v2.6-flash", provider: "opencode-go", updatedAt: Date.now() },
		};
		expect(resolveForSession("mimo-v2.6-flash", cache, SID_A)).toBe("opencode-go");
	});
});