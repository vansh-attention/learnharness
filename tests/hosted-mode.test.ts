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
import { hostedWorkerConcurrencyProblems } from "../src/server/tenant.ts";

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
const SECRET = "test-secret-key-that-is-at-least-32-chars";

function hosted(dataDir: string, body: string, extraEnv: Record<string, string> = {}): unknown {
	const script = `
		const tenant = await import(${mod("src", "server", "tenant.ts")});
		const config = await import(${mod("config.ts")});
		${body}
	`;
	const out = execFileSync(process.execPath, ["--import", TSX_LOADER, "--input-type=module", "--eval", script], {
		cwd: REPO_ROOT,
		encoding: "utf-8",
		env: { ...cleanEnv(), STUDY_HOSTED: "1", LH_DATA_DIR: dataDir, LH_AUTH_FILE: "", STUDY_SECRET_KEY: SECRET, ...extraEnv },
	});
	return JSON.parse(out.trim().split("\n").at(-1)!);
}

/** The parent env minus any real provider keys (hosted mode refuses them). */
function cleanEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const name of Object.keys(env)) {
		if (/_(API_KEY|TOKEN|KEY)$/.test(name) || name.startsWith("AWS_")) delete env[name];
	}
	return env;
}

describe("hosted mode", () => {
	it("exports every API route handler through withTenant (sign-in and MCP token routes excepted)", () => {
		const unwrapped: string[] = [];
		for (const file of routeFiles(path.join(REPO_ROOT, "app", "api"))) {
			const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
			if (rel.startsWith("app/api/auth/")) continue;
			// The MCP endpoint authenticates by OAuth access token, not cookie (tests/hosted-mcp.test.ts).
			if (rel === "app/api/mcp/route.ts") continue;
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

	it("seals each user's key file at rest, bound to its owner", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const { authStore } = await import(${mod("src", "store", "auth.ts")});
			const fs = await import("node:fs");
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			tenant.runAsTenant(alice, () => authStore.setAuthVar("OPENAI_API_KEY", "sk-alice-secret"));
			const aliceFile = tenant.runAsTenant(alice, () => config.FILES.auth);
			const bobFile = tenant.runAsTenant(bob, () => config.FILES.auth);
			const onDisk = fs.readFileSync(aliceFile, "utf8");
			fs.mkdirSync((await import("node:path")).dirname(bobFile), { recursive: true });
			fs.copyFileSync(aliceFile, bobFile);
			const bobReadsCopy = tenant.runAsTenant(bob, () => authStore.authVars());
			const aliceReads = tenant.runAsTenant(alice, () => authStore.authVars());
			console.log(JSON.stringify({ leaks: onDisk.includes("sk-alice-secret"), sealed: JSON.parse(onDisk).sealed, bobReadsCopy, aliceReads }));
		`) as { leaks: boolean; sealed: number; bobReadsCopy: Record<string, string>; aliceReads: Record<string, string> };
		assert.equal(result.leaks, false, "the key must not be on disk in plain text");
		assert.equal(result.sealed, 1);
		assert.equal(result.aliceReads.OPENAI_API_KEY, "sk-alice-secret");
		assert.deepEqual(result.bobReadsCopy, {}, "a copied file must not open for another user");
	});

	it("resolves model keys per user, never from the server env", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const keys = await import(${mod("src", "server", "keys.ts")});
			const { piModels } = await import(${mod("src", "agent", "models.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			tenant.runAsTenant(alice, () => keys.saveKey("OPENAI_API_KEY", "sk-alice-0123456789abcdefghijklmnop"));
			const auth = (models) => models.getAuth("openai").then((r) => r?.auth?.apiKey ?? null).catch(() => null);
			const aliceKey = await tenant.runAsTenant(alice, () => auth(piModels()));
			const bobKey = await tenant.runAsTenant(bob, () => auth(piModels()));
			const noUserKey = await auth(piModels());
			const aliceValue = tenant.runAsTenant(alice, () => keys.keyValue("OPENAI_API_KEY"));
			const bobPresent = tenant.runAsTenant(bob, () => keys.providerKeyPresent("openai"));
			console.log(JSON.stringify({ aliceKey, bobKey, noUserKey, aliceValue, bobPresent, envKey: process.env.OPENAI_API_KEY ?? null, ignore: process.env.LH_IGNORE_ENV_KEYS }));
		`) as Record<string, unknown>;
		assert.equal(result.aliceKey, "sk-alice-0123456789abcdefghijklmnop");
		assert.equal(result.bobKey, null, "bob's calls must not use alice's key");
		assert.equal(result.noUserKey, null, "outside a request no key resolves");
		assert.equal(result.aliceValue, "sk-alice-0123456789abcdefghijklmnop");
		assert.equal(result.bobPresent, false);
		assert.equal(result.envKey, null, "saving a key must not touch the shared process env");
		assert.equal(result.ignore, "1");
	});

	it("refuses to start with a provider key in the server environment", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			let error = null;
			try { await import(${mod("src", "server", "keys.ts")}); } catch (e) { error = String(e.message); }
			console.log(JSON.stringify({ error }));
		`, { OPENAI_API_KEY: "sk-server-shared" }) as { error: string | null };
		assert.match(result.error ?? "", /refuses to start.*OPENAI_API_KEY/);
	});

	it("partitions live registries and events by user, failing closed without one", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const { scopedMap } = await import(${mod("src", "core", "tenant-scope.ts")});
			const events = await import(${mod("src", "core", "events.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			const map = scopedMap();
			tenant.runAsTenant(alice, () => map.set("chat_1", "alice-run"));
			const bobGet = tenant.runAsTenant(bob, () => map.get("chat_1") ?? null);
			const bobKeys = tenant.runAsTenant(bob, () => [...map.keys()]);
			const aliceKeys = tenant.runAsTenant(alice, () => [...map.keys()]);
			let noUserThrows = false;
			try { map.get("chat_1"); } catch { noUserThrows = true; }
			const heard = { alice: [], bob: [] };
			tenant.runAsTenant(alice, () => events.subscribe((e) => heard.alice.push(e.chatId)));
			tenant.runAsTenant(bob, () => events.subscribe((e) => heard.bob.push(e.chatId)));
			tenant.runAsTenant(alice, () => events.emit("record-changed", { chatId: "a1" }));
			tenant.runAsTenant(bob, () => events.emit("record-changed", { chatId: "b1" }));
			events.emit("record-changed", { chatId: "nobody" });
			console.log(JSON.stringify({ bobGet, bobKeys, aliceKeys, noUserThrows, heard }));
		`) as { bobGet: unknown; bobKeys: string[]; aliceKeys: string[]; noUserThrows: boolean; heard: { alice: string[]; bob: string[] } };
		assert.equal(result.bobGet, null, "bob must not see alice's registry entry");
		assert.deepEqual(result.bobKeys, []);
		assert.deepEqual(result.aliceKeys, ["chat_1"]);
		assert.equal(result.noUserThrows, true);
		assert.deepEqual(result.heard, { alice: ["a1"], bob: ["b1"] }, "each window hears only its own user's events");
	});

	it("caps running lessons per user, and keeps turns private", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const live = await import(${mod("src", "server", "turn-liveness.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			const a = tenant.runAsTenant(alice, () => {
				const began = [live.beginTurn("c1"), live.beginTurn("c2")];
				return { began, third: live.turnCapacityRefusal("c3"), sameChat: live.turnCapacityRefusal("c1") };
			});
			const b = tenant.runAsTenant(bob, () => ({ seesAlice: live.isTurnRunning("c1"), refusal: live.turnCapacityRefusal("c1"), began: live.beginTurn("c1") }));
			console.log(JSON.stringify({ a, b }));
		`) as { a: { began: boolean[]; third: string | null; sameChat: string | null }; b: { seesAlice: boolean; refusal: string | null; began: boolean } };
		assert.deepEqual(result.a.began, [true, true]);
		assert.match(result.a.third ?? "", /2 lessons running/);
		assert.equal(result.a.sameChat, null, "the chat's own running turn is the 409 path, not capacity");
		assert.equal(result.b.seesAlice, false, "bob must not see alice's turn");
		assert.equal(result.b.refusal, null);
		assert.equal(result.b.began, true, "same chat id, different user: independent");
	});

	// ── Security pass (2026-12-08): subscriptions, Claude Code, file tools, SSRF ──

	it("switches web subscriptions off, so no shared login owner is ever built", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const subs = await import(${mod("src", "server", "web-subscriptions.ts")});
			const http = await import(${mod("src", "server", "web-subscription-http.ts")});
			const { chatGPTRequest } = await import(${mod("src", "agent", "chatgpt-bridge.ts")});
			const { subscriptionRequest } = await import(${mod("src", "agent", "subscription-bridge.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			let ownerThrows = false;
			try { tenant.runAsTenant(alice, () => subs.webSubscriptionOwner()); } catch { ownerThrows = true; }
			const headers = { "x-learnharness-subscriptions": "1", origin: "http://localhost:3000", host: "localhost:3000" };
			const status = await tenant.runAsTenant(alice, () => http.subscriptionControlsResponse(new Request("http://localhost:3000/api/subscriptions", { headers })));
			const control = await tenant.runAsTenant(alice, () => http.subscriptionControlsResponse(new Request("http://localhost:3000/api/subscriptions", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ providerId: "chatgpt", op: "login" }) })));
			const browser = await tenant.runAsTenant(alice, () => http.subscriptionBrowserResponse(new Request("http://localhost:3000/api/subscriptions/browser?id=00000000-0000-0000-0000-000000000000", { headers })));
			const chatgpt = await tenant.runAsTenant(alice, () => chatGPTRequest("status").then(() => "resolved", () => "rejected"));
			const native = await tenant.runAsTenant(alice, () => subscriptionRequest("snapshot").then(() => "resolved", () => "rejected"));
			console.log(JSON.stringify({ enabled: subs.webSubscriptionsEnabled(), ownerThrows, status: status.status, control: control.status, browser: browser.status, chatgpt, native }));
		`) as Record<string, unknown>;
		assert.equal(result.enabled, false);
		assert.equal(result.ownerThrows, true, "the process-wide owner must never be created in hosted mode");
		assert.equal(result.status, 404);
		assert.equal(result.control, 404, "no login can be started");
		assert.equal(result.browser, 404);
		assert.equal(result.chatgpt, "rejected", "model calls cannot lease a ChatGPT token");
		assert.equal(result.native, "rejected", "model calls cannot lease a Copilot/Grok token");
	});

	it("keeps Claude Code off even when a user's settings turn it on", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const { settingsStore } = await import(${mod("src", "store", "settings.ts")});
			const cc = await import(${mod("src", "server", "claude-code-config.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const out = tenant.runAsTenant(alice, () => {
				settingsStore.writeSettings({ version: 1, claudeCode: { enabled: true } });
				return { stored: settingsStore.readSettings()?.claudeCode?.enabled ?? null, enabled: cc.claudeCodeEnabled(), available: cc.claudeCodeAvailable() };
			});
			console.log(JSON.stringify(out));
		`) as { stored: boolean | null; enabled: boolean; available: boolean };
		assert.equal(result.stored, true, "the setting itself was saved");
		assert.equal(result.enabled, false);
		assert.equal(result.available, false);
		const route = fs.readFileSync(path.join(REPO_ROOT, "app", "api", "claude-code", "route.ts"), "utf8");
		assert.match(route, /if \(process\.env\.STUDY_HOSTED === "1"\) return Response\.json\(\{ error: "Claude Code is not available on the hosted site\." \}, \{ status: 404 \}\)/);
	});

	it("confines file tools to the signed-in user's uploads/ folder", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const fs = await import("node:fs");
			const path = await import("node:path");
			const os = await import("node:os");
			const access = await import(${mod("src", "agent", "tools", "file-access.ts")});
			const serverAccess = await import(${mod("src", "server", "file-access.ts")});
			const shared = await import(${mod("src", "agent", "tools", "fs-shared.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			const outcome = (fn) => { try { return { path: fn() }; } catch { return { denied: true }; } };
			// Nothing installed yet: hosted refuses instead of the open home policy.
			const unwired = outcome(() => tenant.runAsTenant(alice, () => shared.resolveSourcePath("notes.txt")));
			access.setFileAccessPolicy(serverAccess.fileAccessPolicy);
			access.setSourceHome(serverAccess.hostedSourceHome);
			const aliceUploads = tenant.runAsTenant(alice, () => serverAccess.hostedSourceHome());
			const bobUploads = tenant.runAsTenant(bob, () => serverAccess.hostedSourceHome());
			fs.writeFileSync(path.join(aliceUploads, "notes.txt"), "alice");
			fs.writeFileSync(path.join(bobUploads, "secret.txt"), "bob");
			const outside = fs.mkdtempSync(path.join(os.tmpdir(), "study-outside-"));
			fs.writeFileSync(path.join(outside, "x.txt"), "x");
			fs.symlinkSync(outside, path.join(aliceUploads, "escape"), "junction");
			const asAlice = (p) => outcome(() => tenant.runAsTenant(alice, () => shared.resolveSourcePath(p)));
			const notes = fs.realpathSync.native(path.join(aliceUploads, "notes.txt"));
			const policy = tenant.runAsTenant(alice, () => serverAccess.fileAccessPolicy());
			console.log(JSON.stringify({
				unwired,
				policy, aliceUploads,
				relative: asAlice("notes.txt"), tilde: asAlice("~/notes.txt"), absolute: asAlice(path.join(aliceUploads, "notes.txt")), empty: asAlice(undefined),
				notes, uploadsReal: fs.realpathSync.native(aliceUploads),
				home: asAlice(os.homedir()), outside: asAlice(path.join(outside, "x.txt")), dotdot: asAlice("../auth.json"),
				bob: asAlice(path.join(bobUploads, "secret.txt")), symlink: asAlice("escape/x.txt"),
				noUser: outcome(() => shared.resolveSourcePath("notes.txt")),
			}));
		`) as Record<"unwired" | "relative" | "tilde" | "absolute" | "empty" | "home" | "outside" | "dotdot" | "bob" | "symlink" | "noUser", { path?: string; denied?: boolean }> & { policy: { restricted: boolean; folders: string[] }; aliceUploads: string; notes: string; uploadsReal: string };
		assert.equal(result.unwired.denied, true, "an unwired hosted process must not fall back to the server's home");
		assert.deepEqual(result.policy, { restricted: true, folders: [result.aliceUploads] }, "user preferences are ignored");
		assert.equal(result.relative.path, result.notes, "relative paths resolve inside uploads/");
		assert.equal(result.tilde.path, result.notes, "~ is the user's uploads/, not the server's home");
		assert.equal(result.absolute.path, result.notes);
		assert.equal(result.empty.path, result.uploadsReal);
		for (const name of ["home", "outside", "dotdot", "bob", "symlink", "noUser"] as const) {
			assert.equal(result[name].denied, true, `${name} must be refused`);
		}
		const handler = fs.readFileSync(path.join(REPO_ROOT, "src", "server", "chat-handler.ts"), "utf8");
		assert.match(handler, /setFileAccessPolicy\(fileAccessPolicy\);/);
		assert.match(handler, /if \(HOSTED\) setSourceHome\(hostedSourceHome\);/, "the composition root installs the uploads/ home");
	});

	it("keeps the custom endpoint off the server's own network", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const http = await import("node:http");
			let hits = 0;
			const server = http.createServer((req, res) => { hits++; res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ id: "m" }] })); });
			await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
			const base = "http://127.0.0.1:" + server.address().port + "/v1";
			const cp = await import(${mod("src", "server", "custom-provider.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const discovery = await tenant.runAsTenant(alice, () => cp.discoverModels(base));
			const scope = globalThis[Symbol.for("lh.model-scope")];
			const modelCall = await scope.customFetch(base + "/chat/completions", { method: "POST", body: "{}" }).then(() => "reached", (e) => String(e.message));
			server.closeAllConnections(); server.close();
			console.log(JSON.stringify({ discovery, modelCall, hits, hasCustomFetch: typeof scope.customFetch === "function" }));
		`) as { discovery: { ok: boolean }; modelCall: string; hits: number; hasCustomFetch: boolean };
		assert.equal(result.discovery.ok, false, "discovery must not reach loopback");
		assert.equal(result.hasCustomFetch, true);
		assert.match(result.modelCall, /private or local address/, "model calls must not reach loopback");
		assert.equal(result.hits, 0, "the local server never received a request");
	});

	it("caps background model requests server-wide; no user's setting changes the shared cap", () => {
		const run = (extraEnv: Record<string, string> = {}) => hosted(fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-")), `
			const { stores } = await import(${mod("src", "server", "stores.ts")});
			const admission = await import(${mod("src", "agent", "worker-request-admission.ts")});
			const pool = () => globalThis[Symbol.for("lh.worker-request-admission.pool.v1")].limit;
			const before = pool();
			tenant.runAsTenant(tenant.tenantFor(config.SHARED_DATA_ROOT, "alice"), () => {
				stores.settingsStore.writeSettings({ agent: { workerRequestConcurrency: 1 } });
				admission.refreshWorkerRequestAdmission();
			});
			console.log(JSON.stringify({ before, afterUserSetting: pool(), problems: tenant.hostedWorkerConcurrencyProblems() }));
		`, extraEnv);
		assert.deepEqual(run(), { before: 8, afterUserSetting: 8, problems: [] });
		assert.deepEqual(run({ STUDY_WORKER_CONCURRENCY: "3" }), { before: 3, afterUserSetting: 3, problems: [] });
		for (const bad of ["0", "-2", "1.5", "lots"]) {
			assert.equal(hostedWorkerConcurrencyProblems({ STUDY_WORKER_CONCURRENCY: bad } as unknown as NodeJS.ProcessEnv).length, 1, bad);
		}
	});

	it("an engine built for one user refuses to send when called in another user's scope", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-hosted-"));
		const result = hosted(dir, `
			const keys = await import(${mod("src", "server", "keys.ts")});
			const { piModels, piEngineForSpec } = await import(${mod("src", "agent", "models.ts")});
			const alice = tenant.tenantFor(config.SHARED_DATA_ROOT, "alice");
			const bob = tenant.tenantFor(config.SHARED_DATA_ROOT, "bob");
			let fetches = 0;
			globalThis.fetch = async () => { fetches++; throw new Error("network disabled in test"); };
			tenant.runAsTenant(alice, () => keys.saveKey("OPENAI_API_KEY", "sk-alice-0123456789abcdefghijklmnop"));
			const engine = tenant.runAsTenant(alice, () => {
				const id = piModels().getProvider("openai").getModels()[0].id;
				return piEngineForSpec({ provider: "openai", id });
			});
			const send = (who) => tenant.runAsTenant(who, () => engine.streamFn(engine.model, { messages: [] }, {}).result());
			const asBob = await send(bob);
			const bobFetches = fetches;
			const asAlice = await send(alice);
			console.log(JSON.stringify({ bob: [asBob.stopReason, asBob.errorMessage], bobFetches, aliceRefused: /outside its own account/.test(asAlice.errorMessage ?? "") }));
		`) as { bob: [string, string]; bobFetches: number; aliceRefused: boolean };
		assert.deepEqual(result.bob, ["error", "This model request ran outside its own account and was stopped."]);
		assert.equal(result.bobFetches, 0, "nothing was sent for bob with alice's engine");
		assert.equal(result.aliceRefused, false, "the owner's own calls are not blocked");
	});
});
