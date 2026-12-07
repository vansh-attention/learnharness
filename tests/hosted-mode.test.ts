/**
 * HOSTED MODE (STUDY_HOSTED=1): the public multi-user build. Pins the
 * isolation contract: every API route is gated per user, per-user paths fail
 * closed without a signed-in user, and two users never share records or keys.
 *
 * HOSTED is read at module load, so the hosted cases run in fresh child
 * processes with the env set before the first import.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const TSX_LOADER = pathToFileURL(path.join(REPO_ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href;
/** A module specifier that works on every OS (Windows needs file:// URLs). */
const mod = (...segments: string[]) => JSON.stringify(pathToFileURL(path.join(REPO_ROOT, ...segments)).href);
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return routeFiles(full);
		return entry.name === "route.ts" ? [full] : [];
	});
}

/** Run a module body in a fresh hosted process; returns its last JSON line. */
function hosted(dataDir: string, body: string): unknown {
	const script = `
		const tenant = await import(${mod("src", "server", "tenant.ts")});
		const config = await import(${mod("config.ts")});
		${body}
	`;
	const out = execFileSync(process.execPath, ["--import", TSX_LOADER, "--input-type=module", "--eval", script], {
		cwd: REPO_ROOT,
		encoding: "utf-8",
		env: { ...process.env, STUDY_HOSTED: "1", LH_DATA_DIR: dataDir, LH_AUTH_FILE: "" },
	});
	return JSON.parse(out.trim().split("\n").at(-1)!);
}

describe("hosted mode", () => {
	it("exports every API route handler through withTenant (sign-in routes excepted)", () => {
		const unwrapped: string[] = [];
		for (const file of routeFiles(path.join(REPO_ROOT, "app", "api"))) {
			const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
			if (rel.startsWith("app/api/auth/")) continue;
			const source = fs.readFileSync(file, "utf8");
			for (const method of METHODS) {
				const exported = new RegExp(`export (async )?function ${method}\\b|export const ${method}\\b|export \\{[^}]*\\b${method}\\b`).test(source);
				if (!exported) continue;
				if (!new RegExp(`export const ${method} = withTenant\\(`).test(source)) unwrapped.push(`${rel} ${method}`);
			}
		}
		assert.deepEqual(unwrapped, [], "every exported handler must be withTenant(...)");
	});

	it("per-user paths throw with no signed-in user and live under users/<id>/", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			let threw = false;
			try { void config.PATHS.data; } catch (error) { threw = error.name === "TenantMissingError"; }
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const inside = tenant.runAsTenant(alice, () => ({ data: config.PATHS.data, settings: config.FILES.settings, auth: config.FILES.auth, uploads: config.PATHS.uploads }));
			console.log(JSON.stringify({ threw, inside, shared: config.SHARED_DATA_ROOT }));
		`) as { threw: boolean; inside: Record<string, string>; shared: string };
		assert.equal(result.threw, true, "no tenant = fail closed");
		assert.equal(result.shared, dir);
		assert.equal(result.inside.data, path.join(dir, "users", "alice", "data"));
		assert.equal(result.inside.settings, path.join(dir, "users", "alice", "data", "settings.json"));
		assert.equal(result.inside.auth, path.join(dir, "users", "alice", "auth.json"));
		assert.equal(result.inside.uploads, path.join(dir, "users", "alice", "uploads"));
	});

	it("rejects tenant ids that are not a single safe path segment", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const accepted = ["../bob", "a/b", "", "x".repeat(65), "a b", "..", "c:\\\\x"].filter((id) => {
				try { tenant.tenantFor(config.SHARED_DATA_ROOT, id); return true; } catch { return false; }
			});
			console.log(JSON.stringify({ accepted }));
		`) as { accepted: string[] };
		assert.deepEqual(result.accepted, []);
	});

	it("keeps two users' settings and keys apart", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const { settingsStore } = await import(${mod("src", "store", "settings.ts")});
			const { authStore } = await import(${mod("src", "store", "auth.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			tenant.runAsTenant(alice, () => authStore.setAuthVar("OPENAI_API_KEY", "sk-alice"));
			const bobKeys = tenant.runAsTenant(bob, () => authStore.authVars());
			const aliceKeys = tenant.runAsTenant(alice, () => authStore.authVars());
			tenant.runAsTenant(alice, () => settingsStore.writeSettings({ version: 1 }));
			const bobSettings = tenant.runAsTenant(bob, () => settingsStore.readSettings());
			const aliceSettings = tenant.runAsTenant(alice, () => settingsStore.readSettings());
			console.log(JSON.stringify({ bobKeys, aliceKeys, bobSettings, aliceHasSettings: aliceSettings !== null }));
		`) as { bobKeys: Record<string, string>; aliceKeys: Record<string, string>; bobSettings: unknown; aliceHasSettings: boolean };
		assert.equal(result.aliceKeys.OPENAI_API_KEY, "sk-alice");
		assert.equal(result.bobKeys.OPENAI_API_KEY, undefined, "bob must not see alice's key");
		assert.equal(result.aliceHasSettings, true);
		assert.equal(result.bobSettings, null, "bob must not see alice's settings");
	});
});
