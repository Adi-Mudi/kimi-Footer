import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSessionWire } from "../src/session-wire.js";

let home = "";

const SID_A = "session_5e87ca0d-2ae5-492c-802a-36feee5b5531";
const SID_B = "ses_a9b5e323-a2d3-428b-b147-283a3bf63563";
const SID_C = "9c6416f4-5b9e-4d0a-8b84-06662af3cd34";

const PROFILE_LINE = JSON.stringify({
	type: "profile.bind",
	agentId: "main",
	modelAlias: "opencode-go/mimo-v2.6-flash",
	thinkingEffort: "high",
	systemPrompt: "x",
});

const SWITCH_LINE = JSON.stringify({
	type: "config.update",
	agentId: "main",
	modelAlias: "opencode-go-2/mimo-v2.6-flash",
	thinkingEffort: "high",
	time: 1796808896621,
});

const MANAGED_LINE = JSON.stringify({
	type: "profile.bind",
	agentId: "main",
	modelAlias: "managed:zai-coding-plan/glm-5.3",
	thinkingEffort: "high",
	systemPrompt: "x",
});

function makeSession(sessionId: string, wireLines: string[], viaIndex = false): void {
	const dir = join(home, "sessions", `wd_test_${sessionId.slice(-6)}`, sessionId);
	mkdirSync(join(dir, "agents", "main"), { recursive: true });
	writeFileSync(join(dir, "agents", "main", "wire.jsonl"), wireLines.join("\n"), "utf-8");
	if (viaIndex) {
		const indexLine = JSON.stringify({ sessionId, sessionDir: dir, workDir: "/tmp/x" });
		writeFileSync(join(home, "session_index.jsonl"), `${indexLine}\n`, { flag: "a", encoding: "utf-8" });
	}
}

describe("session-wire resolver", () => {
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "session-wire-test-"));
		mkdirSync(join(home, "sessions"), { recursive: true });
	});

	afterEach(() => {
		if (home) {
			rmSync(home, { recursive: true, force: true });
			home = "";
		}
	});

	it("locates a session_ prefixed dir and returns the profile.bind alias", () => {
		makeSession(SID_A, ['{"type":"other"}', PROFILE_LINE]);
		const scan = resolveWire(SID_A);
		expect(scan?.status).toBe("fresh");
		expect(scan?.alias).toBe("opencode-go/mimo-v2.6-flash");
		expect(scan?.providerPrefix).toBe("opencode-go");
	});

	it("last config.update wins over earlier profile.bind", () => {
		makeSession(SID_B, [PROFILE_LINE, SWITCH_LINE], true);
		const scan = resolveWire(SID_B);
		expect(scan?.alias).toBe("opencode-go-2/mimo-v2.6-flash");
		expect(scan?.providerPrefix).toBe("opencode-go-2");
	});

	it("strips managed: prefix and resolves via ses_ dir form from a bare id", () => {
		const dir = join(home, "sessions", "wd_ses", `ses_${SID_C}`);
		mkdirSync(join(dir, "agents", "main"), { recursive: true });
		writeFileSync(join(dir, "agents", "main", "wire.jsonl"), MANAGED_LINE, "utf-8");
		const scan = resolveWire(SID_C);
		expect(scan?.alias).toBe("zai-coding-plan/glm-5.3");
		expect(scan?.providerPrefix).toBe("zai-coding-plan");
	});

	it("returns miss when no modelAlias exists in the stream", () => {
		makeSession(SID_A, ['{"type":"other","agentId":"main"}']);
		const scan = resolveWire(SID_A);
		expect(scan?.status).toBe("miss");
		expect(scan?.providerPrefix).toBeNull();
	});

	it("returns null when the session or wire file does not exist", () => {
		expect(resolveWire("session_does-not-exist")).toBeNull();
		makeSession(SID_A, []);
		rmSync(join(home, "sessions", `wd_test_${SID_A.slice(-6)}`, SID_A, "agents", "main", "wire.jsonl"));
		expect(resolveWire(SID_A)).toBeNull();
	});

	it("stat-gate reports unchanged for identical mtime+size without rescanning", () => {
		makeSession(SID_A, [PROFILE_LINE]);
		const first = resolveWire(SID_A);
		const known = { mtimeMs: first!.mtimeMs, sizeBytes: first!.sizeBytes };
		const second = resolveWire(SID_A, known);
		expect(second?.status).toBe("unchanged");
		expect(second?.alias).toBeNull();
	});

	it("detects a /model switch via changed mtime and returns the new alias", () => {
		makeSession(SID_A, [PROFILE_LINE]);
		const first = resolveWire(SID_A);
		const wirePath = join(
			home,
			"sessions",
			`wd_test_${SID_A.slice(-6)}`,
			SID_A,
			"agents",
			"main",
			"wire.jsonl",
		);
		writeFileSync(wirePath, `${PROFILE_LINE}\n${SWITCH_LINE}`, "utf-8");
		const now = new Date();
		utimesSync(wirePath, now, now);
		const second = resolveWire(SID_A, { mtimeMs: first!.mtimeMs, sizeBytes: first!.sizeBytes });
		expect(second?.status).toBe("fresh");
		expect(second?.providerPrefix).toBe("opencode-go-2");
	});

	it("reads the tail window of an oversized stream", () => {
		const dir = join(home, "sessions", "wd_big", SID_A);
		mkdirSync(join(dir, "agents", "main"), { recursive: true });
		const filler = JSON.stringify({ type: "big", chunk: "x".repeat(4096) });
		const lines = [PROFILE_LINE];
		for (let i = 0; i < 1400; i += 1) lines.push(filler);
		lines.push(SWITCH_LINE);
		writeFileSync(join(dir, "agents", "main", "wire.jsonl"), lines.join("\n"), "utf-8");
		const scan = resolveWire(SID_A);
		expect(scan?.providerPrefix).toBe("opencode-go-2");
	});
});

function resolveWire(sessionId: string, known?: { mtimeMs: number; sizeBytes: number }) {
	return resolveSessionWire(sessionId, known, home);
}