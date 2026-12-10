import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRightZone } from "../bin/render-row1.js";
import {
	KNOWN_PROVIDER_PREFIXES,
	fullModelName,
	resolveForSession,
	resolveProviderId,
	shortLabelFor,
} from "../src/model-detect.js";
import type { QuotaCache } from "../src/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, "..");
const FIXTURE_PATH = join(HERE, "fixtures", "config.sample.toml");
const REFRESH = join(PLUGIN_ROOT, "dist", "hooks", "refresh-cache.js");
const RENDER = join(PLUGIN_ROOT, "dist", "bin", "render-row1.js");

const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

interface ParsedConfig {
	providers: string[];
	models: Array<{ key: string; provider: string; model: string; displayName: string }>;
	modelIndex: Record<string, string>;
}

function parseFixtureConfig(raw: string): ParsedConfig {
	const providers: string[] = [];
	const models: Array<{ key: string; provider: string; model: string; displayName: string }> = [];
	const modelIndex: Record<string, string> = {};

	let section: "none" | "provider" | "model" = "none";
	let key = "";
	let provider = "";
	let model = "";
	let displayName = "";

	const flush = () => {
		if (section === "model" && provider) {
			const cleanProv = provider.replace(/^managed:/, "");
			models.push({ key, provider: cleanProv, model, displayName });
			if (key && !modelIndex[key]) modelIndex[key] = cleanProv;
			if (displayName && !modelIndex[displayName]) modelIndex[displayName] = cleanProv;
			if (model && !modelIndex[model]) modelIndex[model] = cleanProv;
		}
	};

	for (const line of raw.split(/\r?\n/)) {
		const header = line.match(/^\[([^\]]+)\]/);
		if (header) {
			flush();
			const h = header[1];
			const pMatch = h.match(/^providers\.(?:"([^"]+)"|'([^']+)'|(.+))$/);
			const mMatch = h.match(/^models\.(?:"([^"]+)"|'([^']+)'|(.+))$/);
			if (pMatch) {
				section = "provider";
				providers.push((pMatch[1] ?? pMatch[2] ?? pMatch[3]).replace(/^managed:/, ""));
			} else if (mMatch) {
				section = "model";
				key = mMatch[1] ?? mMatch[2] ?? mMatch[3];
			} else {
				section = "none";
			}
			provider = "";
			model = "";
			displayName = "";
			continue;
		}
		if (section !== "model") continue;
		const p = line.match(/^\s*provider\s*=\s*"([^"]+)"/)?.[1];
		if (p) provider = p;
		const m = line.match(/^\s*model\s*=\s*"([^"]+)"/)?.[1];
		if (m) model = m;
		const d = line.match(/^\s*display_name\s*=\s*"([^"]+)"/)?.[1];
		if (d) displayName = d;
	}
	flush();
	return { providers, models, modelIndex };
}

const FIXTURE_RAW = readFileSync(FIXTURE_PATH, "utf-8");
const PARSED = parseFixtureConfig(FIXTURE_RAW);

function fullCache(): QuotaCache {
	return {
		ts: Date.now(),
		model: "openrouter/z-ai/glm-5.3-flash",
		kimi: { wUsed: 10, wLimit: 100, wResetAt: undefined, hUsed: 5, hLimit: 100, hResetAt: undefined, hRemaining: "" },
		minimax: { wUsed: 20, wLimit: 100, wResetAt: undefined, hUsed: 8, hLimit: 100, hResetAt: undefined, hRemaining: "" },
		openrouter: { used: 42, limit: 1000 },
		openrouter2: { used: 99, limit: 1000 },
		opencodeGo: { wUsed: 7, wLimit: 100, wResetAt: undefined, hUsed: 3, hLimit: 100, hResetAt: undefined, hRemaining: "" },
		opencodeGo2: { wUsed: 11, wLimit: 100, wResetAt: undefined, hUsed: 4, hLimit: 100, hResetAt: undefined, hRemaining: "" },
		cline: {
			mUsed: 40,
			mLimit: 100,
			mResetAt: undefined,
			wUsed: 15,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 2,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		},
		zai: null,
		commandcode: null,
		modelIndex: PARSED.modelIndex,
	};
}

describe("golden resolveForSession matrix (populated colliding modelIndex)", () => {
	const cache = fullCache();

	it.each([
		["kimi-code/k3", "kimi-code"],
		["minimax/minimax-m3", "minimax"],
		["openrouter/z-ai/glm-5.3-flash", "openrouter"],
		["openrouter-2/z-ai/glm-5.3-flash", "openrouter-2"],
		["opencode-go/glm-5.3-flash", "opencode-go"],
		["opencode-go-2/mimo-v2.6-flash", "opencode-go-2"],
		["cline-pass/cline-pass/glm-5.3-flash", "cline-pass"],
		["zai-coding-plan/glm-5.3-flash", "zai-coding-plan"],
		["managed:zai-coding-plan/glm-5.3-flash", "zai-coding-plan"],
		["commandcode/deepseek-v4-pro", "commandcode"],
		["managed:commandcode/kimi-k3", "commandcode"],
	])("known prefix %s resolves to %s", (payload, expected) => {
		expect(resolveForSession(payload, cache, null)).toBe(expected);
	});

	it.each([
		"zai/GLM-5.3-Flash",
		"zaa/GLM-5.3-Flash",
		"zhipu/GLM-5.3-Flash",
		"ZAI/glm-5.3-flash",
		"Zhipu/GLM-5.3-Flash",
		"kilo/GLM-5.3-Flash",
		"kilo/kimi-k2",
		"kilo/Kimi K3.1 Pro",
		"cline/MiMo-V2.6-Flash",
		"managed:unknown-prov/glm-5.3-flash",
	])("unknown prefix %s resolves to null BEFORE modelIndex (never hijacks OR/Kimi/OPC-G)", (payload) => {
		expect(resolveForSession(payload, cache, null)).toBeNull();
		const raw = buildRightZone(payload, cache, true, 0) ?? "";
		expect(raw).toBe(`\x1b[38;5;244m${fullModelName(payload)}\x1b[0m`);
	});

	it("preserves exact vendor-namespaced OpenRouter model IDs in modelIndex", () => {
		expect(resolveForSession("nvidia/nemotron-3-ultra-550b-a55b:free", cache, null)).toBe("openrouter");
		expect(resolveForSession("z-ai/glm-5.3-flash", cache, null)).toBe("openrouter");
	});

	it("same-model session disambiguates openrouter-2 over openrouter on vendor/model", () => {
		const c: QuotaCache = {
			...cache,
			sessions: {
				s1: { model: "openrouter-2/z-ai/glm-5.3-flash", provider: "openrouter-2", updatedAt: Date.now() },
			},
		};
		expect(resolveForSession("z-ai/glm-5.3-flash", c, "s1")).toBe("openrouter-2");
	});

	it("renders ZAI label for zai-coding-plan without leaking OR Req metrics", () => {
		const line = strip(buildRightZone("zai-coding-plan/glm-5.3-flash", cache, true, 0) ?? "");
		expect(line).toMatch(/^ZAI {3}glm-5\.3-flash$/);
		expect(line).not.toContain("OR");
		expect(line).not.toContain("Req:");
	});

	it("renders ZAI weekly pending days + 5h credits when zai data exists", () => {
		const zaiCache: QuotaCache = {
			...cache,
			zai: {
				wUsed: 6848,
				wLimit: 10000,
				wResetAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
				hUsed: 124,
				hLimit: 2000,
				hResetAt: new Date(Date.now() + 3_600_000).toISOString(),
				hRemaining: "",
			},
		};
		const line = strip(buildRightZone("zai-coding-plan/glm-5.3-flash", zaiCache, true, 0) ?? "");
		expect(line).toMatch(/^ZAI {3}glm-5\.3-flash {2}W:68%\/\d+d {2}5H:6%$/);
		expect(line).not.toContain("M:");
		expect(line).not.toContain("Req:");
	});

	it("never leaks zai credits into other providers' rows", () => {
		const zaiCache: QuotaCache = {
			...cache,
			zai: {
				wUsed: 6848,
				wLimit: 10000,
				wResetAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
				hUsed: 124,
				hLimit: 2000,
				hResetAt: new Date(Date.now() + 3_600_000).toISOString(),
				hRemaining: "",
			},
		};
		const kimiLine = strip(buildRightZone("kimi-code/k3", zaiCache, true, 0) ?? "");
		expect(kimiLine).toContain("W:10%");
		expect(kimiLine).not.toContain("68%");
	});

	it("renders CMD label for commandcode without leaking other metrics", () => {
		const line = strip(buildRightZone("commandcode/deepseek-v4-pro", cache, true, 0) ?? "");
		expect(line).toMatch(/^CMD {3}deepseek-v4-pro/);
		expect(line).not.toContain("OR");
		expect(line).not.toContain("Req:");
		expect(line).not.toContain("ZAI");
	});

	it("renders CMD monthly + weekly + 5h metrics when commandcode data exists", () => {
		const cmdCache: QuotaCache = {
			...cache,
			commandcode: {
				mUsed: 0.089,
				mLimit: 69.989,
				mResetAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
				wUsed: 0.097,
				wLimit: 35,
				wResetAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
				hUsed: 0.097,
				hLimit: 14,
				hResetAt: new Date(Date.now() + 3_600_000).toISOString(),
				hRemaining: "",
			},
		};
		const line = strip(buildRightZone("commandcode/deepseek-v4-pro", cmdCache, true, 0) ?? "");
		expect(line).toMatch(/^CMD {3}deepseek-v4-pro {2}M:0%\/30d {2}W:0%\/6d {2}5H:0%$/);
		expect(line).not.toContain("Req:");
	});

	it("never leaks commandcode credits into other providers' rows", () => {
		const cmdCache: QuotaCache = {
			...cache,
			commandcode: {
				wUsed: 20,
				wLimit: 35,
				wResetAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
				hUsed: 5,
				hLimit: 14,
				hResetAt: new Date(Date.now() + 3_600_000).toISOString(),
				hRemaining: "",
			},
		};
		const kimiLine = strip(buildRightZone("kimi-code/k3", cmdCache, true, 0) ?? "");
		expect(kimiLine).toContain("W:10%");
		expect(kimiLine).not.toContain("57%");
		const zaiLine = strip(buildRightZone("zai-coding-plan/glm-5.3-flash", cmdCache, true, 0) ?? "");
		expect(zaiLine).not.toContain("57%");
		expect(zaiLine).not.toContain("36%");
	});
});

describe("provider-config contract against config.sample.toml", () => {
	const cache = fullCache();

	it("every [providers.*] id in fixture is either KNOWN with shortLabel or resolves unknown/null", () => {
		expect(PARSED.providers.length).toBeGreaterThanOrEqual(5);
		for (const prov of PARSED.providers) {
			const pid = resolveProviderId(prov);
			if (KNOWN_PROVIDER_PREFIXES.includes(prov)) {
				expect(pid).toBe(prov);
				expect(shortLabelFor(pid)).toBeTruthy();
				expect(resolveForSession(`${prov}/glm-5.3-flash`, cache, null)).toBe(prov);
			} else {
				expect(pid).toBeNull();
				expect(resolveForSession(`${prov}/glm-5.3-flash`, cache, null)).toBeNull();
			}
		}
	});

	it("every [models.*] entry prefixed by its [providers.*] resolves to its own provider", () => {
		for (const m of PARSED.models) {
			expect(resolveForSession(`${m.provider}/${m.model}`, cache, null)).toBe(m.provider);
		}
	});
});

describe("subprocess E2E with 5-provider config.sample.toml", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = mkdtempSync(join(tmpdir(), "kql-contract-"));
		writeFileSync(join(tmpDir, "config.toml"), FIXTURE_RAW, "utf-8");
		writeFileSync(join(tmpDir, "auth.json"), JSON.stringify({}), "utf-8");
	});

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it("refresh-cache builds full colliding modelIndex and render-row1 prevents zai->OR hijack", () => {
		const env = { ...process.env, KIMI_CODE_HOME: tmpDir, XDG_RUNTIME_DIR: tmpDir };
		const start = spawnSync("node", [REFRESH], {
			env,
			input: JSON.stringify({
				hook_event_name: "SessionStart",
				session_id: "sess_zai",
				model: { provider: "zai-coding-plan", model: "glm-5.3-flash" },
			}),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(start.status).toBe(0);

		const cachePath = join(tmpDir, "kimi-quota-line-quota-cache.json");
		const diskCache = JSON.parse(readFileSync(cachePath, "utf-8")) as QuotaCache;
		diskCache.openrouter = { used: 42, limit: 1000 };
		diskCache.opencodeGo = {
			wUsed: 7,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 3,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		};
		diskCache.opencodeGo2 = {
			wUsed: 11,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 4,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		};
		writeFileSync(cachePath, JSON.stringify(diskCache));

		const renderZaiPrefix = spawnSync("node", [RENDER], {
			env,
			input: JSON.stringify({ model: "zai/GLM-5.3-Flash", cwd: "/tmp/proj", sessionId: "sess_zai" }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(renderZaiPrefix.status).toBe(0);
		const zaiUnknownOut = strip(renderZaiPrefix.stdout);
		expect(zaiUnknownOut).toContain("GLM-5.3-Flash");
		expect(zaiUnknownOut).not.toContain("OR");
		expect(zaiUnknownOut).not.toContain("Req:");

		const renderZaiKnown = spawnSync("node", [RENDER], {
			env,
			input: JSON.stringify({
				model: "zai-coding-plan/glm-5.3-flash",
				cwd: "/tmp/proj",
				sessionId: "sess_zai",
			}),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(renderZaiKnown.status).toBe(0);
		const zaiKnownOut = strip(renderZaiKnown.stdout);
		expect(zaiKnownOut).toContain("ZAI");
		expect(zaiKnownOut).toContain("glm-5.3-flash");
		expect(zaiKnownOut).not.toContain("OR");
		expect(zaiKnownOut).not.toContain("Req:");

		const renderSwitched = spawnSync("node", [RENDER], {
			env,
			input: JSON.stringify({ model: "opencode-go/mimo-v2.6-flash", cwd: "/tmp/proj", sessionId: "sess_zai" }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(renderSwitched.status).toBe(0);
		const switchedOut = strip(renderSwitched.stdout);
		expect(switchedOut).toContain("OPC-G");
		expect(switchedOut).toContain("W:7%");
		expect(switchedOut).not.toContain("ZAI");
const renderSwitched2 = spawnSync("node", [RENDER], {
			env,
			input: JSON.stringify({
				model: "opencode-go-2/mimo-v2.6-flash",
				cwd: "/tmp/proj",
				sessionId: "sess_zai",
			}),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(renderSwitched2.status).toBe(0);
		const switchedOut2 = strip(renderSwitched2.stdout);
		expect(switchedOut2).toContain("OPC-G2");
		expect(switchedOut2).toContain("W:11%");
		expect(switchedOut2).not.toContain("OPC-G ");
	});

	it("two sessions with the same display name resolve to their own accounts via wire truth", () => {
		const SID_A = "session_aaaaaaaa-1111-4222-8333-444444444444";
		const SID_B = "session_bbbbbbbb-2222-4333-8444-555555555555";
		const env = { ...process.env, KIMI_CODE_HOME: tmpDir, XDG_RUNTIME_DIR: tmpDir };
		const wireA = JSON.stringify({
			type: "profile.bind",
			agentId: "main",
			modelAlias: "opencode-go/mimo-v2.6-flash",
			thinkingEffort: "high",
			systemPrompt: "x",
		});
		const wireB = JSON.stringify({
			type: "profile.bind",
			agentId: "main",
			modelAlias: "opencode-go-2/mimo-v2.6-flash",
			thinkingEffort: "high",
			systemPrompt: "x",
		});
		for (const [sid, line] of [
			[SID_A, wireA],
			[SID_B, wireB],
		] as const) {
			const dir = join(tmpDir, "sessions", `wd_${sid.slice(8, 14)}`, sid, "agents", "main");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "wire.jsonl"), line, "utf-8");
		}

		const start = spawnSync("node", [REFRESH], {
			env,
			input: JSON.stringify({ hook_event_name: "SessionStart", session_id: SID_A }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(start.status).toBe(0);

		const cachePath = join(tmpDir, "kimi-quota-line-quota-cache.json");
		const diskCache = JSON.parse(readFileSync(cachePath, "utf-8")) as QuotaCache;
		diskCache.opencodeGo = {
			wUsed: 7,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 3,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		};
		diskCache.opencodeGo2 = {
			wUsed: 11,
			wLimit: 100,
			wResetAt: undefined,
			hUsed: 4,
			hLimit: 100,
			hResetAt: undefined,
			hRemaining: "",
		};
		diskCache.wire = {
			[SID_A]: {
				provider: "opencode-go",
				alias: "opencode-go/mimo-v2.6-flash",
				mtimeMs: 0,
				sizeBytes: 0,
				checkedAt: Date.now(),
			},
			[SID_B]: {
				provider: "opencode-go-2",
				alias: "opencode-go-2/mimo-v2.6-flash",
				mtimeMs: 0,
				sizeBytes: 0,
				checkedAt: Date.now(),
			},
		};
		writeFileSync(cachePath, JSON.stringify(diskCache));

		const renderA = spawnSync("node", [RENDER], {
			env,
			input: JSON.stringify({ model: "mimo-v2.6-flash", cwd: "/tmp/proj", sessionId: SID_A }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(renderA.status).toBe(0);
		const outA = strip(renderA.stdout);
		expect(outA).toContain("OPC-G ");
		expect(outA).toContain("W:7%");
		expect(outA).not.toContain("OPC-G2");

		const renderB = spawnSync("node", [RENDER], {
			env,
			input: JSON.stringify({ model: "mimo-v2.6-flash", cwd: "/tmp/proj", sessionId: SID_B }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(renderB.status).toBe(0);
		const outB = strip(renderB.stdout);
		expect(outB).toContain("OPC-G2");
		expect(outB).toContain("W:11%");
		expect(outB).not.toContain("OPC-G ");
	});

	it("colliding display names claim no provider; executing session wins (provider-first)", () => {
		const TOML_KEY = "api_key";
		const OR_KEY = "or-test";
		const ZAI_KEY = "zai-test";
		const collideDir = mkdtempSync(join(tmpdir(), "kql-collide-"));
		writeFileSync(
			join(collideDir, "config.toml"),
			[
				"[providers.openrouter]",
				`${TOML_KEY} = "${OR_KEY}"`,
				"",
				"[providers.zai-coding-plan]",
				`${TOML_KEY} = "${ZAI_KEY}"`,
				"",
				"[models.\"openrouter/z-ai/glm-5.3\"]",
				"provider = \"openrouter\"",
				"model = \"z-ai/glm-5.3\"",
				"display_name = \"GLM-5.3\"",
				"",
				"[models.\"zai-coding-plan/glm-5.3\"]",
				"provider = \"zai-coding-plan\"",
				"model = \"glm-5.3\"",
				"display_name = \"GLM-5.3\"",
			].join("\n"),
			"utf-8",
		);
		const collideEnv = { ...process.env, KIMI_CODE_HOME: collideDir, XDG_RUNTIME_DIR: collideDir };
		const start = spawnSync("node", [REFRESH], {
			env: collideEnv,
			input: JSON.stringify({
				hook_event_name: "SessionStart",
				session_id: "sess_glm",
				model: { provider: "zai-coding-plan", model: "glm-5.3" },
			}),
			encoding: "utf-8",
			timeout: 5_000,
		});
		expect(start.status).toBe(0);

		const diskCache = JSON.parse(
			readFileSync(join(collideDir, "kimi-quota-line-quota-cache.json"), "utf-8"),
		) as QuotaCache;
		expect(diskCache.modelIndex?.["GLM-5.3"]).toBeUndefined();
		expect(diskCache.modelIndex?.["zai-coding-plan/glm-5.3"]).toBe("zai-coding-plan");
		expect(diskCache.sessions?.sess_glm?.provider).toBe("zai-coding-plan");

		const noSession = spawnSync("node", [RENDER], {
			env: collideEnv,
			input: JSON.stringify({ model: "GLM-5.3", cwd: "/tmp/proj" }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		const noSessionOut = strip(noSession.stdout);
		expect(noSessionOut).toContain("GLM-5.3");
		expect(noSessionOut).not.toContain("OR");
		expect(noSessionOut).not.toContain("Req:");

		const withSession = spawnSync("node", [RENDER], {
			env: collideEnv,
			input: JSON.stringify({ model: "GLM-5.3", cwd: "/tmp/proj", sessionId: "sess_glm" }),
			encoding: "utf-8",
			timeout: 5_000,
		});
		const withSessionOut = strip(withSession.stdout);
		expect(withSessionOut).toContain("ZAI");
		expect(withSessionOut).toContain("GLM-5.3");
		expect(withSessionOut).not.toContain("OR");

		rmSync(collideDir, { recursive: true, force: true });
	});
});
