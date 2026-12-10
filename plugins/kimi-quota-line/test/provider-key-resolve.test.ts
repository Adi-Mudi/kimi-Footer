import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let tmpHome = "";
const prevHome = process.env.KIMI_CODE_HOME;
const prevEnv1 = process.env.OPENCODE_API_KEY;
const prevEnv2 = process.env.OPENCODE_API_KEY_2;

const TOML_KEY = "api_key";
const TOML_ENV_KEY = "api_key_env";

const CONFIG = [
	`[providers.opencode-go]`,
	`base_url = "https://opencode.ai/inference/go/openai/v1"`,
	`${TOML_ENV_KEY} = "TEST_OC_ENV_1"`,
	``,
	`[providers.opencode-go.custom_headers]`,
	`x-opencode-session = "ses_one"`,
	``,
	`[providers.opencode-go-2]`,
	`base_url = "https://opencode.ai/inference/go/openai/v1"`,
	`${TOML_ENV_KEY} = "TEST_OC_ENV_2"`,
	``,
	`[providers.cline-pass]`,
	`base_url = "https://api.cline.bot/api/v1"`,
	`${TOML_KEY} = "cline-section-key"`,
	``,
	`[providers.openrouter]`,
	`${TOML_KEY} = "openrouter-section-key"`,
	``,
	`[providers.openrouter-2]`,
	`${TOML_KEY} = "openrouter2-section-key"`,
	``,
	`[providers.zai-coding-plan]`,
	`${TOML_KEY} = "zai-section-key"`,
	``,
	`[providers.commandcode]`,
	`${TOML_KEY} = "commandcode-section-key"`,
	``,
].join("\n");

async function loadModule() {
	vi.resetModules();
	return await import("../src/openrouter-fetcher.js");
}

describe("readProviderApiKey: section-scoped + api_key_env", () => {
	beforeEach(() => {
		tmpHome = mkdtempSync(join(tmpdir(), "provider-key-test-"));
		writeFileSync(join(tmpHome, "config.toml"), CONFIG, "utf-8");
		process.env.KIMI_CODE_HOME = tmpHome;
		process.env.TEST_OC_ENV_1 = "oc-key-account-1";
		process.env.TEST_OC_ENV_2 = "oc-key-account-2";
	});

	afterEach(() => {
		if (prevHome === undefined) delete process.env.KIMI_CODE_HOME;
		else process.env.KIMI_CODE_HOME = prevHome;
		if (prevEnv1 === undefined) delete process.env.OPENCODE_API_KEY;
		else process.env.OPENCODE_API_KEY = prevEnv1;
		if (prevEnv2 === undefined) delete process.env.OPENCODE_API_KEY_2;
		else process.env.OPENCODE_API_KEY_2 = prevEnv2;
		delete process.env.TEST_OC_ENV_1;
		delete process.env.TEST_OC_ENV_2;
		if (tmpHome) {
			rmSync(tmpHome, { recursive: true, force: true });
			tmpHome = "";
		}
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("resolves inline api_key from the matching section only", async () => {
		const { readProviderApiKey } = await loadModule();
		expect(readProviderApiKey("cline-pass")).toBe("cline-section-key");
		expect(readProviderApiKey("openrouter")).toBe("openrouter-section-key");
		expect(readProviderApiKey("openrouter-2")).toBe("openrouter2-section-key");
		expect(readProviderApiKey("zai-coding-plan")).toBe("zai-section-key");
		expect(readProviderApiKey("commandcode")).toBe("commandcode-section-key");
	});

	it("resolves api_key_env from the environment", async () => {
		const { readProviderApiKey } = await loadModule();
		expect(readProviderApiKey("opencode-go")).toBe("oc-key-account-1");
		expect(readProviderApiKey("opencode-go-2")).toBe("oc-key-account-2");
	});

	it("does not leak a later section's api_key when the section has only api_key_env", async () => {
		const { readProviderApiKey } = await loadModule();
		const key = readProviderApiKey("opencode-go");
		expect(key).not.toBe("cline-section-key");
		expect(key).not.toContain("sk_");
		expect(key).toBe("oc-key-account-1");
	});

	it("returns null when the env var is unset", async () => {
		delete process.env.TEST_OC_ENV_1;
		const { readProviderApiKey } = await loadModule();
		expect(readProviderApiKey("opencode-go")).toBeNull();
	});

	it("returns null for an unknown provider section", async () => {
		const { readProviderApiKey } = await loadModule();
		expect(readProviderApiKey("does-not-exist")).toBeNull();
		expect(readProviderApiKey("minimax")).toBeNull();
	});

	it("opencode-go prefix does not match the opencode-go-2 section", async () => {
		const { readProviderApiKey } = await loadModule();
		const scoped = readProviderApiKey("opencode-go");
		const scoped2 = readProviderApiKey("opencode-go-2");
		expect(scoped).toBe("oc-key-account-1");
		expect(scoped2).toBe("oc-key-account-2");
		expect(scoped).not.toBe(scoped2);
	});
});