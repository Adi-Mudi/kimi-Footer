import { describe, expect, it, vi } from "vitest";
import {
	applyProviderPreference,
	parseProviderPrefs,
} from "../src/model-detect.js";
import { buildRow1 } from "../bin/render-row1.js";
import type { QuotaCache, StatusLinePayload } from "../src/types.js";

const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("parseProviderPrefs", () => {
	it("parses name=providerId pairs case-insensitively", () => {
		const prefs = parseProviderPrefs("GLM-5.3-Flash=zai-coding-plan, glm-5.3 = ZAI-CODING-PLAN");
		expect(prefs.get("glm-5.3-flash")).toBe("zai-coding-plan");
		expect(prefs.get("glm-5.3")).toBe("zai-coding-plan");
	});

	it("drops unknown provider ids and malformed pairs", () => {
		const prefs = parseProviderPrefs("A=not-a-provider,B=kimi-code,,,=x");
		expect(prefs.size).toBe(1);
		expect(prefs.get("b")).toBe("kimi-code");
	});

	it("returns an empty map for missing input", () => {
		expect(parseProviderPrefs(undefined).size).toBe(0);
		expect(parseProviderPrefs("").size).toBe(0);
	});
});

describe("applyProviderPreference", () => {
	const prefs = parseProviderPrefs("GLM-5.3-Flash=zai-coding-plan");

	it("prefixes a bare display name with the declared provider", () => {
		expect(applyProviderPreference("GLM-5.3-Flash", prefs)).toBe("zai-coding-plan/GLM-5.3-Flash");
	});

	it("leaves provider-qualified payloads untouched", () => {
		expect(applyProviderPreference("zai-coding-plan/glm-5.3", prefs)).toBe("zai-coding-plan/glm-5.3");
		expect(applyProviderPreference("opencode-go/mimo-v2.6-flash", prefs)).toBe(
			"opencode-go/mimo-v2.6-flash",
		);
	});

	it("leaves names with no declaration untouched", () => {
		expect(applyProviderPreference("mimo-v2.6-flash", prefs)).toBe("mimo-v2.6-flash");
		expect(applyProviderPreference("GLM-5.3", prefs)).toBe("GLM-5.3");
	});
});

describe("render honors KIMI_QUOTA_LINE_PROVIDERS for ambiguous display names", () => {
	const zaiCache: QuotaCache = {
		ts: Date.now(),
		model: null,
		kimi: null,
		minimax: null,
		zai: {
			wUsed: 6900,
			wLimit: 10000,
			wResetAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
			hUsed: 200,
			hLimit: 2000,
			hResetAt: new Date(Date.now() + 3_600_000).toISOString(),
			hRemaining: "",
		},
	};

	function payload(model: string): StatusLinePayload {
		return {
			model,
			cwd: "/tmp/proj",
			gitBranch: null,
			permissionMode: "manual",
			planMode: false,
			contextUsage: 0,
			contextTokens: 0,
			maxContextTokens: 0,
			sessionId: "s1",
			version: "0",
		};
	}

	it("renders the declared provider's bars for an ambiguous display name", () => {
		vi.stubEnv("KIMI_QUOTA_LINE_PROVIDERS", "GLM-5.3-Flash=zai-coding-plan");
		const prefs = parseProviderPrefs(process.env.KIMI_QUOTA_LINE_PROVIDERS);
		const line = strip(
			buildRow1({ ...payload("GLM-5.3-Flash"), model: applyProviderPreference("GLM-5.3-Flash", prefs) }, zaiCache, 200, null, 0),
		);
		expect(line).toContain("ZAI");
		expect(line).toContain("GLM-5.3-Flash");
		expect(line).toMatch(/W:69%\/\d+d/);
		expect(line).toContain("5H:10%");
		vi.unstubAllEnvs();
	});

	it("without a declaration the ambiguous name claims nobody", () => {
		const line = strip(buildRow1(payload("GLM-5.3-Flash"), zaiCache, 200, null, 0));
		expect(line).toContain("GLM-5.3-Flash");
		expect(line).not.toContain("ZAI");
		expect(line).not.toContain("W:");
	});
});
