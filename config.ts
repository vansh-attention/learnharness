import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOSTED, requireTenant } from "./src/server/tenant.ts";

/** Repository root (this file is at <root>/config.ts). */
export const ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * THE data-location seam (the Electron contract, 2026-09-17): LH_DATA_DIR
 * relocates every MUTABLE record — chat sessions, graph ledgers, the
 * embedding model cache — when set. The desktop shell points it at
 * userData so nothing is written inside the read-only .app bundle
 * (macOS translocation guarantees the bundle is read-only anyway).
 * Unset (plain web dev / repo work) it resolves to the repo's data/,
 * byte-for-byte as before. Read-only assets (prompts) stay ROOT-anchored
 * on purpose: they ship inside the app bundle by design.
 */
// Mutable runtime paths are not deployment assets. Turbopack analyzes each
// path-producing call independently, so derived paths need their own opt-out.
// Keep ROOT/teacherPrompt traceable: read-only shipped assets still belong.
const DATA_ROOT = process.env.LH_DATA_DIR
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR)
	: path.join(/* turbopackIgnore: true */ ROOT, "data");

/**
 * HOSTED MODE (STUDY_HOSTED=1, 2026-12-07): LH_DATA_DIR is the server's
 * volume and holds every user under users/<id>/ (src/server/tenant.ts). Each
 * user's records live in users/<id>/data/ and their keys in users/<id>/auth.json,
 * resolved from the request's tenant at CALL time; with no tenant in scope the
 * per-user paths throw (fail closed). Outside hosted mode every path below is
 * the fixed value it always was.
 */
export { HOSTED };
/** Server-wide records that belong to no user (accounts, the model catalog cache). */
export const SHARED_DATA_ROOT = DATA_ROOT;

function dataRoot(): string {
	return HOSTED ? path.join(/* turbopackIgnore: true */ requireTenant().root, "data") : DATA_ROOT;
}
function graphRoot(): string {
	return path.join(/* turbopackIgnore: true */ dataRoot(), "graph");
}

export const PATHS = {
	root: ROOT,
	/** Teacher system prompt — the agent's instructions (src/agent/). */
	teacherPrompt: path.join(ROOT, "src", "agent", "system-prompt.md"),
	get data() { return dataRoot(); },
	/** Chat sessions (AI SDK UIMessage transcripts, one JSON file per chat). */
	get chats() { return path.join(/* turbopackIgnore: true */ dataRoot(), "chats"); },
	get graph() { return graphRoot(); },
	/** Debug artifacts (env-gated): data/debug/provider-events/<chatId>.jsonl
	 * raw provider stream recordings (src/agent/provider-events.ts). */
	get debug() { return path.join(/* turbopackIgnore: true */ dataRoot(), "debug"); },
	/** Hosted mode only: the user's uploaded files — the only folder the
	 *  hosted file tools can see. */
	get uploads() { return path.join(/* turbopackIgnore: true */ requireTenant().root, "uploads"); },
};

// ─── Models ────────────────────────────────────────────────────────────────
// BYOK ALL THE WAY DOWN (owner, 2026-09-22): there are NO factory default
// models. Every engine resolves from the user's model slots (settings.json
// models section: strong/cheap/vision) over per-role/ChatSettings overrides,
// and a chain that ends empty REFUSES honestly (503 models_not_configured).
// .env stays for secrets (API keys) only. What remains here are ENGINE
// CONSTRUCTION FACTS: the thinking-level scale and the default order.

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Every agent role in the app. The conversation pair (prober/teacher)
 *  resolves chat.model → strong slot; background roles resolve their own
 *  override → tier slot (core/settings-resolution.ts ROLE_SLOT). */
export type ModelRole =
	| "prober"
	| "teacher"
	| "researcher"
	| "demoBuilder"
	| "visualMaker"
	| "pdfReader"
	| "extractor"
	| "auditor"
	| "sideQuestion";

/**
 * The LIVE graph store (src/store/graph.ts) — owned by the app's extraction
 * pipeline. Line shapes: src/core/contracts.ts. CHAINS ARE THE STORED
 * TRUTH (owner, 2026-09-30): edges are a derived view, never stored.
 */
export const LEDGER_FILES = {
	get nodes() { return path.join(/* turbopackIgnore: true */ graphRoot(), "nodes.jsonl"); },
	get chains() { return path.join(/* turbopackIgnore: true */ graphRoot(), "chains.jsonl"); },
	get sessions() { return path.join(/* turbopackIgnore: true */ graphRoot(), "sessions.jsonl"); },
	/** Per-message extraction coverage (contracts/graph.ts CoverageEntry;
	 *  the checkpoint's replacement for chat extractions — notes keep
	 *  sessions.jsonl, whole-file as they are). */
	get coverage() { return path.join(/* turbopackIgnore: true */ graphRoot(), "coverage.jsonl"); },
};

/**
 * Notes-import bookkeeping (NOT a ledger): one JSON map, src-id → NotesSource
 * record (contracts/graph.ts) — the file path + import time + the run's usage
 * log. Read-modify-write like a chat file, not append-only like the ledgers.
 */
/* SOURCES_FILE: see FILES.sources below. */
/** Presentation-only source names/folder placement; never extraction identity. */
/* SOURCE_ORGANIZATION_FILE: see FILES.sourceOrganization below. */
/** The layout ledger (read-modify-write like sources.json): nodeId →
 *  {x,y} resting positions from the incremental settle (core/layout.ts).
 *  Carries an updatedAt stamp for future live-physics conflict handling. */
/* POSITIONS_FILE: see FILES.positions below. */

/**
 * Graph render settings (the settings-panel controls): one small JSON blob,
 * read-modify-write. Shared shape/sanitizer: src/core/render-settings.ts.
 */
/* RENDER_SETTINGS_FILE: see FILES.renderSettings below. */

/** The graph-family FORMAT STAMP sidecar (schema-versioning wave,
 *  2026-10-10): one version for the whole family — the four JSONL ledgers,
 *  sources.json, render-settings.json. LAZY v1: absent = v1; the first
 *  graph-family write creates it. positions.json is REBUILDABLE and rides
 *  along unversioned by design (owner ruling). */
/* GRAPH_FORMAT_FILE: see FILES.graphFormat below. */

/**
 * THE USER SETTINGS RECORD (settings-storage wave, 2026-09-19): one
 * versioned, DELTA-shaped JSON blob at the data-dir seam holding every
 * non-secret product preference — general, agent (background
 * model/thinking overrides + tool toggles + prompt-override switches),
 * appearance, graph. Explicit user choices only: ABSENT keys resolve to the
 * factory defaults compiled into src/core/settings.ts (FACTORY_SETTINGS), so
 * a software update that adds a knob (new tool, new role, new appearance
 * field) needs no migration — old records simply lack the new keys. The
 * version field is a PRIVATE schema counter for breaking shape changes
 * only (field renamed/meaning changed), unrelated to the app release
 * version. Secrets (API keys, login tokens) NEVER live here — auth.json /
 * .env.local keep that role. (The `chat` default-settings section died
 * with per-session models, owner 2026-09-28 — sessions own their model
 * from birth, stamped from the strong slot.)
 */
/* SETTINGS_FILE: see FILES.settings below. */

/**
 * User prompt-override files (settings-storage wave, 2026-09-19): the
 * per-segment system-prompt overrides mirroring the SOURCE layout
 * (src/agent/prompts/) — the shared base as prompts/system-prompt.md,
 * fragments as prompts/teacher/<file> / prompts/prober/<file>. File
 * PRESENCE alone is not the override: settings.json's agent.prompts map
 * (segmentPath → boolean) is the explicit switch, so a user can keep a
 * customized file on disk but run the source default to compare. The
 * segment list itself is ALWAYS derived from source at runtime (the
 * loader in src/store/prompt-overrides.ts) — code updates that add,
 * remove, or reorder fragments adapt automatically; an override keyed to
 * a vanished segment stops composing but stays on disk.
 */
/* PROMPTS_OVERRIDE_DIR: see FILES.promptsOverrideDir below. */

/**
 * Imported custom themes (theme wave, 2026-11-04): one `<id>.json` per
 * theme (core/themes.ts ThemeFile shape), written by POST /api/themes and
 * listed beside the built-in presets. The settings record names the
 * active one by id (appearance.theme).
 */
/* THEMES_DIR: see FILES.themesDir below. */

/**
 * THE AUTH/KEY STORE (auth-keys wave, 2026-09-19): BYOK provider keys in a
 * flat {VAR: value} JSON map — the SAME file the Electron app has always
 * hand-edited (owner decision: option A, zero migration). Desktop main.cjs
 * passes LH_AUTH_FILE pointing at userData/auth.json (mode 0600); in dev
 * (no Electron) the default is the repo-root auth.json (gitignored, same
 * pattern as .env.local — a worktree may symlink it to the master copy).
 * The SERVER reads/writes this file directly at call time (no restart to
 * change a key); it reflects the values into process.env at boot with
 * FILL-GAP precedence — real environment variables (incl. .env.local in
 * dev) always win (src/server/keys.ts). Hand-edits still work: the file is
 * re-read from disk on every API access. Secrets NEVER go in settings.json
 * — this file keeps that role, alongside .env.local.
 */
/** The local (non-hosted) auth file location. */
const LOCAL_AUTH_FILE = process.env.LH_AUTH_FILE
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_AUTH_FILE)
	: path.join(/* turbopackIgnore: true */ ROOT, "auth.json");
/* AUTH_FILE: see FILES.auth below. */

/**
 * Every single-file data path, resolved at CALL time (hosted mode: from the
 * request's user). Read `FILES.settings` where the value is used; never copy
 * it into a module-level constant, or hosted users would share one file.
 */
export const FILES = {
	get sources() { return path.join(/* turbopackIgnore: true */ graphRoot(), "sources.json"); },
	get sourceOrganization() { return path.join(/* turbopackIgnore: true */ graphRoot(), "source-organization.json"); },
	get positions() { return path.join(/* turbopackIgnore: true */ graphRoot(), "positions.json"); },
	get renderSettings() { return path.join(/* turbopackIgnore: true */ graphRoot(), "render-settings.json"); },
	get graphFormat() { return path.join(/* turbopackIgnore: true */ graphRoot(), "format.json"); },
	get settings() { return path.join(/* turbopackIgnore: true */ dataRoot(), "settings.json"); },
	get promptsOverrideDir() { return path.join(/* turbopackIgnore: true */ dataRoot(), "prompts"); },
	get themesDir() { return path.join(/* turbopackIgnore: true */ dataRoot(), "themes"); },
	/** Hosted: users/<id>/auth.json (outside the user's data/ folder). */
	get auth() { return HOSTED ? path.join(/* turbopackIgnore: true */ requireTenant().root, "auth.json") : LOCAL_AUTH_FILE; },
};
