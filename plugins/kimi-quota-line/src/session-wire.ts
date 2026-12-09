import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface WireStat {
	mtimeMs: number;
	sizeBytes: number;
}

export interface WireScan {
	status: "unchanged" | "fresh" | "miss";
	alias: string | null;
	providerPrefix: string | null;
	mtimeMs: number;
	sizeBytes: number;
}

const FULL_SCAN_LIMIT = 4 * 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 512 * 1024;

const ALIAS_RE = /"modelAlias":"((?:[^"\\]|\\.)*)"/g;

function kimiHome(home?: string): string {
	return home || process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code");
}

export function stripManagedPrefix(alias: string): string {
	return alias.replace(/^managed:/, "");
}

export function providerPrefixOf(alias: string): string | null {
	const clean = stripManagedPrefix(alias);
	const slash = clean.indexOf("/");
	if (slash <= 0) return null;
	return clean.slice(0, slash);
}

function sessionIdDirCandidates(sessionId: string): string[] {
	const raw = sessionId.trim();
	if (!raw) return [];
	const bases = [raw, raw.replace(/^session_/, ""), raw.replace(/^ses_/, "")];
	const out: string[] = [];
	for (const base of bases) {
		if (!base) continue;
		for (const candidate of [base, `session_${base}`, `ses_${base}`]) {
			if (!out.includes(candidate)) out.push(candidate);
		}
	}
	return out;
}

function dirFromIndex(home: string, sessionId: string): string | null {
	try {
		const raw = readFileSync(join(home, "session_index.jsonl"), "utf-8");
		const needle = `"sessionId":"${sessionId}"`;
		for (const line of raw.split("\n")) {
			if (!line.includes(needle)) continue;
			const parsed = JSON.parse(line) as { sessionDir?: string };
			if (parsed.sessionDir && existsSync(parsed.sessionDir)) return parsed.sessionDir;
		}
	} catch {}
	return null;
}

function dirByProbe(home: string, sessionId: string): string | null {
	try {
		const root = join(home, "sessions");
		const workDirs = readdirSync(root);
		for (const workDir of workDirs) {
			for (const candidate of sessionIdDirCandidates(sessionId)) {
				const dir = join(root, workDir, candidate);
				if (existsSync(dir)) return dir;
			}
		}
	} catch {}
	return null;
}

export function locateSessionDir(sessionId: string, home?: string): string | null {
	const id = sessionId.trim();
	if (!id) return null;
	const base = kimiHome(home);
	return dirFromIndex(base, id) ?? dirByProbe(base, id);
}

export function extractLastModelAlias(buffer: string): string | null {
	ALIAS_RE.lastIndex = 0;
	let last: RegExpExecArray | null = null;
	let match: RegExpExecArray | null;
	while ((match = ALIAS_RE.exec(buffer)) !== null) {
		last = match;
	}
	const found = last?.[1];
	return found ? (JSON.parse(`"${found}"`) as string) : null;
}

function readWindow(path: string, start: number, length: number): string {
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		const buf = Buffer.alloc(length);
		const bytesRead = readSync(fd, buf, 0, length, start);
		return buf.toString("utf-8", 0, bytesRead);
	} catch {
		return "";
	} finally {
		if (fd !== null) closeSync(fd);
	}
}

function readWireAlias(path: string): { alias: string | null; mtimeMs: number; sizeBytes: number } | null {
	try {
		const st = statSync(path);
		let buffer: string;
		if (st.size <= FULL_SCAN_LIMIT) {
			buffer = readFileSync(path, "utf-8");
		} else {
			const head = readWindow(path, 0, HEAD_BYTES);
			const tail = readWindow(path, Math.max(0, st.size - TAIL_BYTES), TAIL_BYTES);
			buffer = `${head}\n${tail}`;
		}
		return { alias: extractLastModelAlias(buffer), mtimeMs: st.mtimeMs, sizeBytes: st.size };
	} catch {
		return null;
	}
}

export function resolveSessionWire(sessionId: string, known?: WireStat, home?: string): WireScan | null {
	const id = sessionId.trim();
	if (!id) return null;
	const dir = locateSessionDir(id, home);
	if (!dir) return null;
	const wirePath = join(dir, "agents", "main", "wire.jsonl");
	if (!existsSync(wirePath)) return null;
	let st: { mtimeMs: number; size: number };
	try {
		st = statSync(wirePath);
	} catch {
		return null;
	}
	if (known && known.mtimeMs === st.mtimeMs && known.sizeBytes === st.size) {
		return { status: "unchanged", alias: null, providerPrefix: null, mtimeMs: st.mtimeMs, sizeBytes: st.size };
	}
	const read = readWireAlias(wirePath);
	if (!read) return null;
	const alias = read.alias ? stripManagedPrefix(read.alias) : null;
	return {
		status: alias ? "fresh" : "miss",
		alias,
		providerPrefix: alias ? providerPrefixOf(alias) : null,
		mtimeMs: read.mtimeMs,
		sizeBytes: read.sizeBytes,
	};
}
