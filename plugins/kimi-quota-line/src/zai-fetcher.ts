import type { QuotaData } from "./types.js";
import { readProviderApiKey } from "./openrouter-fetcher.js";

const QUOTA_LIMIT_URL = "https://api.z.ai/api/monitor/usage/quota/limit";
const FETCH_TIMEOUT_MS = 4000;
const COOLDOWN_MS = 60_000;

let currentData: QuotaData | null = null;
let cooldownUntil = 0;

interface ZaiLimit {
	type?: string;
	unit?: number;
	number?: number;
	usage?: number;
	currentValue?: number;
	remaining?: number;
	percentage?: number;
	nextResetTime?: number;
}

interface ZaiQuotaResponse {
	success?: boolean;
	data?: { limits?: ZaiLimit[] };
}

export function getZaiData(): QuotaData | null {
	return currentData;
}

function windowPair(limit: ZaiLimit | undefined): {
	used: number;
	limit: number;
	resetAt: string | undefined;
} | null {
	if (!limit) return null;
	const used =
		typeof limit.currentValue === "number" && Number.isFinite(limit.currentValue) ? limit.currentValue : null;
	const cap = typeof limit.usage === "number" && Number.isFinite(limit.usage) && limit.usage > 0 ? limit.usage : null;
	if (used === null || cap === null) return null;
	const resetAt =
		typeof limit.nextResetTime === "number" && Number.isFinite(limit.nextResetTime) && limit.nextResetTime > 0
			? new Date(limit.nextResetTime).toISOString()
			: undefined;
	return { used, limit: cap, resetAt };
}

function windowFor(limits: ZaiLimit[], unit: number, count: number): ZaiLimit | undefined {
	return limits.find((entry) => entry?.unit === unit && entry?.number === count);
}

export async function fetchZaiUsage(): Promise<void> {
	if (Date.now() < cooldownUntil) return;
	const key = readProviderApiKey("zai-coding-plan");
	if (!key) {
		currentData = null;
		return;
	}
	try {
		const res = await fetch(QUOTA_LIMIT_URL, {
			headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 429) {
			cooldownUntil = Date.now() + COOLDOWN_MS;
			currentData = null;
			return;
		}
		if (!res.ok) {
			currentData = null;
			return;
		}
		const text = await res.text();
		let json: ZaiQuotaResponse;
		try {
			json = JSON.parse(text) as ZaiQuotaResponse;
		} catch {
			cooldownUntil = Date.now() + COOLDOWN_MS;
			currentData = null;
			return;
		}
		if (json.success === false) {
			currentData = null;
			return;
		}
		const limits = Array.isArray(json.data?.limits) ? json.data.limits : [];
		const w = windowPair(windowFor(limits, 6, 1));
		const h = windowPair(windowFor(limits, 3, 5));
		if (!w && !h) {
			currentData = null;
			return;
		}
		currentData = {
			wUsed: w?.used ?? 0,
			wLimit: w?.limit ?? 0,
			wResetAt: w?.resetAt,
			hUsed: h?.used ?? 0,
			hLimit: h?.limit ?? 0,
			hResetAt: h?.resetAt,
			hRemaining: "",
		};
	} catch {
		currentData = null;
	}
}
