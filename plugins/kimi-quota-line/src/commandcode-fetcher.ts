import type { QuotaData } from "./types.js";
import { readProviderApiKey } from "./openrouter-fetcher.js";

const API_BASE = "https://api.commandcode.ai";
const FETCH_TIMEOUT_MS = 4000;
const COOLDOWN_MS = 60_000;

let currentData: QuotaData | null = null;
let cooldownUntil = 0;

interface WindowLimit {
	used?: number;
	cap?: number;
	resetAt?: number | string;
}

interface CreditsResponse {
	credits?: { monthlyCredits?: number };
	windowLimits?: { fiveHour?: WindowLimit; weekly?: WindowLimit };
}

interface SubscriptionResponse {
	data?: { currentPeriodStart?: string; currentPeriodEnd?: string };
}

interface SummaryResponse {
	totalMonthlyCredits?: number;
}

export function getCommandCodeData(): QuotaData | null {
	return currentData;
}

export function isCommandCodeModel(modelIdOrName?: string): boolean {
	const id = (modelIdOrName ?? "").toString().toLowerCase();
	return id.startsWith("commandcode/") || id.includes("commandcode");
}

function num(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function isoReset(v: number | string | undefined): string | undefined {
	if (typeof v === "number" && Number.isFinite(v) && v > 0) {
		const ms = v >= 1e12 ? v : v * 1000;
		return new Date(ms).toISOString();
	}
	if (typeof v === "string" && v.length > 0) return v;
	return undefined;
}

function windowPair(w: WindowLimit | undefined): {
	used: number;
	limit: number;
	resetAt: string | undefined;
} | null {
	const used = num(w?.used);
	const cap = num(w?.cap);
	if (used === undefined || cap === undefined) return null;
	return { used, limit: cap, resetAt: isoReset(w?.resetAt) };
}

function buildUrl(path: string, orgId?: string, since?: string): string {
	const params = new URLSearchParams();
	if (orgId) params.set("orgId", orgId);
	if (since) params.set("since", since);
	const query = params.toString();
	return `${API_BASE}${path}${query ? `?${query}` : ""}`;
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown | null> {
	const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	if (res.status === 401 || res.status === 403 || res.status === 429) {
		cooldownUntil = Date.now() + COOLDOWN_MS;
		return null;
	}
	if (!res.ok) return null;
	return (await res.json()) as unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function fetchCommandCodeUsage(): Promise<void> {
	if (Date.now() < cooldownUntil) return;
	const key = readProviderApiKey("commandcode");
	if (!key) {
		currentData = null;
		return;
	}
	const headers = { Authorization: `Bearer ${key}`, Accept: "application/json" };
	try {
		const whoami = await getJson(buildUrl("/alpha/whoami"), headers);
		if (!isRecord(whoami) || (!isRecord(whoami.user) && !isRecord(whoami.org))) {
			currentData = null;
			return;
		}
		const org = isRecord(whoami.org) ? whoami.org : undefined;
		const orgId = typeof org?.id === "string" ? org.id : undefined;

		const [creditsRaw, subsRaw] = await Promise.all([
			getJson(buildUrl("/alpha/billing/credits", orgId), headers),
			getJson(buildUrl("/alpha/billing/subscriptions", orgId), headers),
		]);
		const since =
			isRecord(subsRaw) && isRecord(subsRaw.data) && typeof subsRaw.data.currentPeriodStart === "string"
				? subsRaw.data.currentPeriodStart
				: undefined;
		const summaryRaw = await getJson(buildUrl("/alpha/usage/summary", orgId, since), headers);

		const credits = isRecord(creditsRaw) ? (creditsRaw as CreditsResponse) : null;
		const subs = isRecord(subsRaw) ? (subsRaw as SubscriptionResponse) : null;
		const summary = isRecord(summaryRaw) ? (summaryRaw as SummaryResponse) : null;

		const h = windowPair(credits?.windowLimits?.fiveHour);
		const w = windowPair(credits?.windowLimits?.weekly);
		const monthlyRemaining = num(credits?.credits?.monthlyCredits);
		const monthlyUsed = num(summary?.totalMonthlyCredits);
		const mResetAt = typeof subs?.data?.currentPeriodEnd === "string" ? subs.data.currentPeriodEnd : undefined;

		const hasMonthly = monthlyUsed !== undefined && monthlyRemaining !== undefined;
		if (!h && !w && !hasMonthly) {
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
			mUsed: hasMonthly ? monthlyUsed : undefined,
			mLimit: hasMonthly ? monthlyUsed + monthlyRemaining : undefined,
			mResetAt: hasMonthly ? mResetAt : undefined,
		};
	} catch {
		currentData = null;
	}
}
