import { describe, expect, it } from "vitest";
import { fetchKimiUsage, getKimiData } from "../src/kimi-fetcher.js";
import { fetchMinimaxUsage, getMinimaxData } from "../src/minimax-fetcher.js";
import {
	PROVIDERS,
	clineProvider,
	commandcodeProvider,
	kimiProvider,
	minimaxProvider,
	opencodeGo2Provider,
	opencodeGoProvider,
	openrouter2Provider,
	openrouterProvider,
	zaiProvider,
} from "../src/providers.js";
import type { QuotaCache } from "../src/types.js";

describe("provider registry", () => {
	it("lists providers in fixed cache-key order", () => {
		expect(PROVIDERS.map((p) => p.id)).toEqual([
			"kimi",
			"minimax",
			"openrouter",
			"openrouter-2",
			"opencode-go",
			"opencode-go-2",
			"cline-pass",
			"zai-coding-plan",
			"commandcode",
		]);
	});

	it("wraps the existing fetcher functions without moving them", () => {
		expect(kimiProvider.fetch).toBe(fetchKimiUsage);
		expect(kimiProvider.getData).toBe(getKimiData);
		expect(minimaxProvider.fetch).toBe(fetchMinimaxUsage);
		expect(minimaxProvider.getData).toBe(getMinimaxData);
	});

	it("cacheKey maps onto the matching QuotaCache field", () => {
		expect(kimiProvider.cacheKey).toBe("kimi");
		expect(minimaxProvider.cacheKey).toBe("minimax");
		expect(openrouterProvider.cacheKey).toBe("openrouter");
		expect(openrouter2Provider.cacheKey).toBe("openrouter2");
		expect(opencodeGoProvider.cacheKey).toBe("opencodeGo");
		expect(opencodeGo2Provider.cacheKey).toBe("opencodeGo2");
		expect(clineProvider.cacheKey).toBe("cline");
		expect(zaiProvider.cacheKey).toBe("zai");
		expect(commandcodeProvider.cacheKey).toBe("commandcode");
	});

	it("shortLabel matches locked design", () => {
		expect(kimiProvider.shortLabel).toBe("Kimi");
		expect(minimaxProvider.shortLabel).toBe("MM");
		expect(openrouterProvider.shortLabel).toBe("OR");
		expect(openrouter2Provider.shortLabel).toBe("OR2");
		expect(opencodeGoProvider.shortLabel).toBe("OPC-G");
		expect(opencodeGo2Provider.shortLabel).toBe("OPC-G2");
		expect(clineProvider.shortLabel).toBe("CL-P");
		expect(zaiProvider.shortLabel).toBe("ZAI");
		expect(commandcodeProvider.shortLabel).toBe("CMD");
	});

	it("aliasPrefixes cover all known prefixes", () => {
		const prefixes = PROVIDERS.flatMap((p) => p.aliasPrefixes).sort();
		expect(prefixes).toEqual([
			"cline-pass",
			"commandcode",
			"kimi-code",
			"minimax",
			"opencode-go",
			"opencode-go-2",
			"openrouter",
			"openrouter-2",
			"zai-coding-plan",
		]);
	});

	it("matches delegates to detectors", () => {
		expect(kimiProvider.matches("kimi-for-coding")).toBe(true);
		expect(kimiProvider.matches("K3-256k")).toBe(true);
		expect(minimaxProvider.matches("minimax-m2")).toBe(true);
		expect(opencodeGoProvider.matches("opencode-go/kimi-k3")).toBe(true);
		expect(opencodeGo2Provider.matches("opencode-go-2/mimo-v2.6-flash")).toBe(true);
		expect(openrouterProvider.matches("openrouter/anthropic/claude-opus-4.8")).toBe(true);
		expect(clineProvider.matches("cline-pass/cline-pass/muse")).toBe(true);
		expect(zaiProvider.matches("zai-coding-plan/glm-5.3-flash")).toBe(true);
		expect(commandcodeProvider.matches("commandcode/deepseek-v4-pro")).toBe(true);
		expect(commandcodeProvider.matches("kimi-code/k3")).toBe(false);
	});

	it("heartbeat assembly fills provider fields in order", () => {
		const cache = {
			ts: 1,
			model: "m",
			kimi: null,
			minimax: null,
			openrouter: null,
			openrouter2: null,
			opencodeGo: null,
			opencodeGo2: null,
			cline: null,
			zai: null,
			commandcode: null,
		} as QuotaCache;
		const filled: string[] = [];
		for (const p of PROVIDERS) {
			const key = p.cacheKey;
			const data = p.getData();
			if (data !== null && data !== undefined) {
				(cache as unknown as Record<string, unknown>)[key] = data;
			}
			filled.push(key);
		}
		expect(filled).toEqual([
			"kimi",
			"minimax",
			"openrouter",
			"openrouter2",
			"opencodeGo",
			"opencodeGo2",
			"cline",
			"zai",
			"commandcode",
		]);
		expect(Object.keys(cache)).toEqual([
			"ts",
			"model",
			"kimi",
			"minimax",
			"openrouter",
			"openrouter2",
			"opencodeGo",
			"opencodeGo2",
			"cline",
			"zai",
			"commandcode",
		]);
	});
});
