# AGENTS.md — kimi-quota-line

Guidance for AI sessions working in this directory.

## Layout

- `kimi.plugin.json` — plugin manifest (manifest field reference: kimi-code Plugins doc)
- `src/` — TypeScript source modules. Mostly pure; one I/O exception noted below.
  - `types.ts` — shared interfaces (`QuotaData`, `RequestQuotaData`, `QuotaCache`, `StatusLinePayload`, `GitInfo`). `QuotaData` optional monthly fields: `mUsed` / `mLimit` / `mResetAt`.
  - `quota-cache.ts` — quota cache file read/write (lock-protected at call sites; atomic tmp+rename writes)
  - `file-lock.ts` — `withFileLock` advisory file lock helper (exclusive-create `wx` acquisition, no TOCTOU)
  - `git-cache.ts` — mtime-keyed git cache (`.git/HEAD` + `.git/index` mtimes + maxAge). Atomic tmp+rename writes. Never TTL-only.
  - `model-detect.ts` — model-name detectors (`isKimiModel` / `isMinimaxModel`) + provider-alias resolution (`parseModelAlias`, `resolveActiveProviderId`, `KNOWN_PROVIDER_PREFIXES`). The only model-detection import allowed in `bin/`. Read-only I/O via `session-wire.ts` (session wire truth) — bounded, stat-gated.
  - `helpers.ts` — pace-color (`weeklyPaceColor` 168 h, `monthlyPaceColor` 720 h / 24 h grace, `sessionPaceColor` 5 h) + statusFg + formatRemaining (no bars, no pace-hours text)
  - `label-blink.ts` — pure ANSI blink helpers (`BLINK_QUARTER_PERIOD_MS`, `pickBlinkPhase`, `formatProviderLabel`, `formatBlinkingSegment`, `formatWorktreeMarker`). Imports only from `./types.js`.
  - `kimi-fetcher.ts` — Kimi API fetch + module-level `currentData`. Monthly: `usages.limit_month_total` / `limit_month_code` (`used_ratio` → `mUsed`/`mLimit=100`).
  - `minimax-fetcher.ts` — MiniMax Coding Plan fetch + module-level `currentData`, auto-region (5H + weekly only; no monthly yet)
  - `opencode-go-fetcher.ts` — OpenCode Go usage (rolling/weekly/monthly percent meters). Monthly kept when `usage.monthly.percent` is a number.
  - `cline-fetcher.ts` — Cline Pass usage-limits fetch (`https://api.cline.bot/api/v1/users/me/plan/usage-limits` via `readProviderApiKey("cline-pass")`) + module-level `currentData` (monthly/weekly/five_hour `percentUsed` + `resetsAt`, 4 s timeout, 60 s cooldown).
  - `providers.ts` — provider registry (`QuotaProvider` entries wrapping the fetchers, each declaring `aliasPrefixes`). Hook-side only: `bin/` must not import it (it transitively pulls the fetchers' credential reads) — the render resolves prefixes via the pure `KNOWN_PROVIDER_PREFIXES` table instead. To add a provider, see its header doc.
  - `git-footer.ts` — git branch + dirty count.
  - `session-wire.ts` — per-session provider truth: locates the session dir (`session_index.jsonl` first, bounded probe fallback), reads durable `profile.bind`/`config.update` events from `agents/main/wire.jsonl`, LAST `modelAlias` wins, `managed:` stripped. Stat-gated; head 64 KB + tail 512 KB windows for streams over 4 MB. Read-only. ONE bounded `git --no-optional-locks status --porcelain=v2 --branch` subprocess on mtime-cache miss (300 ms timeout). Worktree detection reads `.git` directly (no subprocess). Branch prefers kimi-code's stdin `gitBranch`.
  - `sunset-dir.ts` — sunset gradient folder styling
  - `width.ts` — terminal width detection
- `hooks/` — entry points invoked by kimi-code, built to `dist/hooks/` by `tsc`.
  - `refresh-cache.ts` — hook target (SessionStart + SessionHeartbeat). Writes only the quota cache.
- `bin/` — entry point invoked by `tui.toml [status_line].command`, built to `dist/bin/`.
  - `render-row1.ts` — status-line renderer (reads quota cache + stdin payload; dirty count via the mtime cache in `getGitDetails`). Metrics order when monthly present: `M:%` → `W:%` → `5H:%`; `M:` hidden if absent. OR/OR2 stay `Req: used/limit`.
- `tools/` — dev workflow helpers, no Kimi runtime role.
  - `sync-to-managed.mjs` — no-symlink dev workflow helper
- `skills/quota-line/SKILL.md` — auto-loaded at session start
- `commands/refresh.md` — `/refresh` slash command
- `SYSTEM.md` — system-prompt contribution loaded while plugin is enabled
- `test/` — vitest suites
- `dist/` — built output (gitignored; do not edit)

## Layer rules

The plugin splits into five layers. Each has a single direction of responsibility. Import direction: source modules depend on `types.ts` only. Entry points (`hooks/`, `bin/`) depend on source modules. Skills and commands are markdown.

| Layer | Role | Imports from | Imported by |
| --- | --- | --- | --- |
| Skills | Markdown knowledge loaded by the agent | nothing | Kimi runtime |
| Commands | Markdown slash commands invoked by the user | nothing | Kimi runtime |
| Hooks | Entry points fired by Kimi lifecycle events | source modules | Kimi runtime |
| Bin | Entry point invoked by `tui.toml [status_line].command` | source modules | kimi-code TUI |
| Tools | `.mjs` helpers used by the dev loop only | nothing | local dev workflow |
| Source | Pure modules (no I/O) | `types.ts` only | hooks + bin + tests |

The five hard rules below are enforced by `test/architecture.test.ts`. Do not violate them; the test will fail in CI.

1. **Render is read-only.** `bin/render-row1.ts` must not call `fetch`, must not write files, must not spawn subprocesses itself. It reads the quota cache, the stdin payload, and the mtime-keyed git cache only.
2. **Hooks do I/O.** `hooks/refresh-cache.ts` may call APIs, write caches, block up to 30 s. It is the only layer that talks to Kimi/MiniMax.
3. **`bin/` must not import the fetcher modules.** The fetchers read `auth.json` at module init; importing even a pure function from them pulls the credential read into every render. Model detection comes from `src/model-detect.ts` only. The same applies to the provider registry `src/providers.ts`, which imports the fetchers.
4. **Source modules stay pure — except the cache/git/session-wire modules.** Anything in `src/` (except `src/quota-cache.ts`, `src/git-cache.ts`, `src/file-lock.ts`, `src/git-footer.ts`, `src/session-wire.ts`) must not import `node:fs`, `node:child_process`, or `fetch`. `src/git-footer.ts` spawns ONE bounded git subprocess on mtime-cache miss by design. `src/session-wire.ts` does READ-ONLY, stat-gated filesystem access (session_index.jsonl + per-session wire.jsonl, head/tail windows for oversized files) — no writes, no subprocess, no network.
5. **Skills and commands are markdown only.** No executable code lives under `skills/` or `commands/`.

## Architecture diagram

Runtime data flow. Lock boundaries are explicit so future contributors know where concurrency is controlled.

```
SessionStart / SessionHeartbeat
          │
          ▼
hooks/refresh-cache.ts  ──(fetch)──▶  Kimi API
          │                            MiniMax API
          ▼
$XDG_RUNTIME_DIR/
  quota-cache.json        ◀── withFileLock(quota.lock)
          │
          ▼
bin/render-row1.ts  ──(read)──▶  quota-cache  (read-only)
          │
          ├─▶  src/label-blink.ts  ──(formatProviderLabel)──▶  Kimi label blink
          │
          └─▶  src/git-footer.ts  ──(live)──▶  git status --porcelain | wc -l
                                                       git rev-parse --abbrev-ref HEAD
                                                       git rev-parse --git-dir
          │
          ▼
stdout → kimi-code TUI row 1
```

The render path is the strictest: from `bin/render-row1.ts` downward, the outside world is touched only by `readQuotaCache`, `readStdin`, the `.git` mtime stats, and — on mtime-cache miss — ONE bounded `git --no-optional-locks status` subprocess. Everything else in `src/` is pure and runs in well under the 300 ms status-line budget.

Two disk caches, two lock regimes:
- **Quota cache** — written only by the hook under `withFileLock(quota.lock)`; read-only in render. Atomic tmp+rename writes.
- **Git cache** — mtime-keyed (`cwd` + `.git/HEAD` + `.git/index` mtimes + maxAge, default 2000 ms, env `KIMI_GIT_MAX_AGE_MS`, 0 = always live). Validity is checked at READ time against CURRENT mtimes — the v1.3.1 write-time-TTL staleness bug is structurally impossible. Plain file edits do not touch `.git/index`, so counts can be up to maxAge old (documented blind spot; ccstatusline ships the same trade-off). Atomic tmp+rename writes.

## Commands

```bash
npm install            # one time (or pnpm install if available)
npm run typecheck      # tsc --noEmit
npm test               # vitest run (full suite)
npm run stress         # vitest run test/stress.test.ts only
npm run build          # tsc -p tsconfig.build.json → dist/
npm run sync           # cp source → $KIMI_CODE_HOME/plugins/managed/kimi-quota-line/ (+ patch tui.toml, bump installed.json)
./tools/install.sh     # one-shot: build + sync + reload hint
npm run test:watch
npm run build:watch
```

After `npm run sync`, open kimi-code and run `/plugins reload`.

## Golden rules

1. **Real imports only.** Never write tests against re-implemented copies of functions. Tests import the actual `src/*.ts` and `scripts/*.ts` modules.
2. **Fixed status colors are intentional.** Bars use `statusFg()` truecolor (`#28a745` / `#e0a800` / `#dc3545`). Do NOT swap them for theme tokens — see the dim color note below for the one accepted deviation.
3. **Dim color is a fixed ANSI gray (`\x1b[38;5;244m`).** The status-line script has no access to the active kimi-code theme at runtime, so we emit a single color. Bar colors stay truecolor.
4. **No real network, no real secrets in tests.** Tests mock `fetch` via subprocess (`spawnSync`); they use fake keys; they redirect `$XDG_RUNTIME_DIR` and `$KIMI_CODE_HOME` to tmp dirs.
5. **`src/` stays pure — except the cache/git modules.** Anything that touches stdin/stdout/filesystem stays in `hooks/`, `bin/`, `tools/`, or the dedicated cache modules (`src/quota-cache.ts`, `src/git-cache.ts`). `src/helpers.ts`, `src/sunset-dir.ts`, `src/model-detect.ts`, and the fetchers must remain importable from tests with no side effects. `src/git-footer.ts` is the git exception — ONE bounded subprocess on mtime-cache miss, by design.
6. **TypeScript everywhere.** No `.js` or `.mjs` source except the dev-only `scripts/sync-to-managed.mjs` (which is plain Node and needs no build).
7. **Build before testing subprocess code.** `cache-roundtrip.test.ts` and `stress.test.ts` spawn `dist/scripts/*.js`. Run `npm run build` after any change to `scripts/*.ts`.
8. **Module imports use `.js` extensions** even for `.ts` files (NodeNext ESM resolution).

## When you change something

1. Run `pnpm typecheck` — must be clean.
2. Run `npm test` — all green or stop. (Stress test excluded; runs separately via `npm run stress` to avoid system-noise flakes.)
3. If you changed `scripts/*.ts`, run `npm run build`.
4. Run `npm run stress` — all green or stop.
5. Update `CHANGELOG.md` (Added/Fixed/Changed) in the same change.
