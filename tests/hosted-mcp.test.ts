/**
 * THE STUDY MCP SERVER (hosted, STUDY_MCP=1; owner 2026-12-08). Pins the
 * contract: off unless switched on; OAuth discovery documents; every request
 * needs a valid access token for this endpoint with study:read and a live
 * consent; the token's user sees only their own lessons, graph and uploads;
 * nothing is ever written; Disconnect takes effect at once.
 *
 * HOSTED and MCP_ENABLED are read at module load, so each case runs in a
 * fresh child process with the env set before the first import, against a
 * real Better Auth instance on a temporary data root.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { hostedAuthConfigProblems } from "../src/server/hosted-auth.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const TSX_LOADER = pathToFileURL(path.join(REPO_ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href;
const mod = (...segments: string[]) => JSON.stringify(pathToFileURL(path.join(REPO_ROOT, ...segments)).href);
const SECRET = "test-secret-key-that-is-at-least-32-chars";

function cleanEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const name of Object.keys(env)) {
		if (/_(API_KEY|TOKEN|KEY|SECRET)$/.test(name) || name.startsWith("AWS_") || name.startsWith("STUDY_") || name.startsWith("BETTER_AUTH")) delete env[name];
	}
	return env;
}

function hosted(body: string, extraEnv: Record<string, string>): Record<string, unknown> {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "study-mcp-"));
	const script = `
		const tenant = await import(${mod("src", "server", "tenant.ts")});
		const config = await import(${mod("config.ts")});
		const web = await import(${mod("src", "server", "mcp", "http.ts")});
		${body}
	`;
	let out: string;
	try {
		out = execFileSync(process.execPath, ["--import", TSX_LOADER, "--input-type=module", "--eval", script], {
			cwd: REPO_ROOT,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				...cleanEnv(), STUDY_HOSTED: "1", LH_DATA_DIR: dataDir, LH_AUTH_FILE: "", STUDY_SECRET_KEY: SECRET,
				BETTER_AUTH_SECRET: SECRET, BETTER_AUTH_URL: "http://localhost:3000", GOOGLE_CLIENT_ID: "test", GOOGLE_CLIENT_SECRET: "test",
				...extraEnv,
			},
		});
	} catch (error) {
		// Only the child's own failure, not Better Auth's schema warnings.
		const stderr = String((error as { stderr?: string }).stderr ?? "").split("\n").filter((line) => !line.includes("[Better Auth]")).join("\n");
		throw new Error(`hosted child failed:\n${stderr.slice(-3000)}`);
	}
	return JSON.parse(out.trim().split("\n").at(-1)!);
}

const MCP_ON = { STUDY_MCP: "1" };

/** Sets up alice and bob (each with a lesson, a graph fact and an upload),
 *  alice's consent for one client, and helpers to call /api/mcp. */
const SETUP = `
	const fs = await import("node:fs");
	const path = await import("node:path");
	const crypto = await import("node:crypto");
	const { hostedAuth, mcpResourceUrl } = await import(${mod("src", "server", "hosted-auth.ts")});
	const conns = await import(${mod("src", "server", "mcp", "connections.ts")});
	const { stores } = await import(${mod("src", "server", "stores.ts")});
	const auth = await hostedAuth();
	const ctx = await auth.$context;
	const user = async (email) => (await ctx.internalAdapter.createUser({ email, name: email, emailVerified: true })).id;
	const alice = await user("alice@example.com");
	const bob = await user("bob@example.com");
	const as = (id, fn) => tenant.runAsTenant(tenant.tenantFor(config.SHARED_DATA_ROOT, id), fn);
	const seed = (id, who) => as(id, () => {
		const chat = stores.chatStore.createChat(who + " lesson");
		stores.graphStore.appendNode({ id: "n_" + crypto.randomBytes(6).toString("hex"), name: who + " fact", statement: who + " knows photosynthesis", aliases: [], createdAt: new Date().toISOString(), provenance: [{ chatId: chat.id, messageId: "m1" }] });
		fs.mkdirSync(config.PATHS.uploads, { recursive: true });
		fs.writeFileSync(path.join(config.PATHS.uploads, who + "-notes.md"), "# " + who + " notes");
		return { chat: chat.id, uploads: config.PATHS.uploads };
	});
	const aliceData = seed(alice, "alice");
	const bobData = seed(bob, "bob");
	// Open Dynamic Client Registration: the fallback path real MCP clients use.
	const registered = await auth.api.registerOAuthClient({ body: { client_name: "Test Client", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" } });
	const CLIENT = registered.client_id;
	await ctx.adapter.create({ model: "oauthConsent", data: { clientId: CLIENT, userId: alice, scopes: ["study:read"], createdAt: new Date(), updatedAt: new Date() } });
	// Shaped like the provider's access tokens: issuer = the authorization server (…/api/auth).
	const token = async (claims = {}) => (await auth.api.signJWT({ body: { payload: { iss: ctx.baseURL, sub: alice, aud: mcpResourceUrl(), azp: CLIENT, scope: "study:read", ...claims } } })).token;
	let rpcId = 0;
	const rpc = async (bearer, method, params = {}, headers = {}) => {
		const res = await web.mcpEndpoint(new Request("http://localhost:3000/api/mcp", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(bearer ? { authorization: "Bearer " + bearer } : {}), ...headers },
			body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
		}));
		const text = await res.text();
		const frames = text.split("\\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
		const data = frames.at(-1) ?? (text.startsWith("{") ? JSON.parse(text) : null);
		return { status: res.status, www: res.headers.get("www-authenticate"), data };
	};
	const toolText = (r) => (r.data?.result?.content ?? []).map((c) => c.text).join("\\n");
	const call = async (bearer, name, args = {}) => {
		const r = await rpc(bearer, "tools/call", { name, arguments: args });
		return { status: r.status, text: toolText(r), isError: r.data?.result?.isError === true };
	};
	const hashTree = (dir) => {
		const out = {};
		const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out[path.relative(dir, f)] = crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); } };
		walk(dir);
		return out;
	};
`;

describe("hosted MCP server", () => {
	it("is off unless STUDY_MCP=1: the endpoint and discovery documents are 404", () => {
		const result = hosted(`
			const mcp = await web.mcpEndpoint(new Request("http://localhost:3000/api/mcp", { method: "POST", body: "{}" }));
			const prm = await web.protectedResourceMetadata(new Request("http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"));
			const asm = await web.authorizationServerMetadata(new Request("http://localhost:3000/.well-known/oauth-authorization-server/api/auth"));
			const list = await web.mcpConnectionsGet();
			console.log(JSON.stringify({ enabled: tenant.MCP_ENABLED, statuses: [mcp.status, prm.status, asm.status, list.status] }));
		`, {});
		assert.deepEqual(result, { enabled: false, statuses: [404, 404, 404, 404] });
	});

	it("needs an https site address when switched on (plain http only on localhost)", () => {
		const base = { BETTER_AUTH_SECRET: SECRET, GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y", STUDY_MCP: "1" } as unknown as NodeJS.ProcessEnv;
		assert.deepEqual(hostedAuthConfigProblems({ ...base, BETTER_AUTH_URL: "https://study.example.com" }), []);
		assert.deepEqual(hostedAuthConfigProblems({ ...base, BETTER_AUTH_URL: "http://localhost:3000" }), []);
		assert.match(hostedAuthConfigProblems({ ...base, BETTER_AUTH_URL: "http://study.example.com" }).join(), /https/);
	});

	it("publishes OAuth discovery documents: study:read is the only data scope, offline_access adds a refresh token", () => {
		const result = hosted(`
			const prm = await (await web.protectedResourceMetadata(new Request("http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"))).json();
			const asm = await (await web.authorizationServerMetadata(new Request("http://localhost:3000/.well-known/oauth-authorization-server/api/auth"))).json();
			console.log(JSON.stringify({ prm, asm: { issuer: asm.issuer, registration: asm.registration_endpoint, cimd: asm.client_id_metadata_document_supported, auth: asm.token_endpoint_auth_methods_supported, scopes: asm.scopes_supported } }));
		`, MCP_ON) as { prm: Record<string, unknown>; asm: Record<string, unknown> };
		assert.equal(result.prm.resource, "http://localhost:3000/api/mcp");
		assert.deepEqual(result.prm.authorization_servers, ["http://localhost:3000/api/auth"]);
		assert.deepEqual(result.prm.scopes_supported, ["study:read"], "the resource itself needs only study:read");
		assert.equal(result.asm.issuer, "http://localhost:3000/api/auth");
		assert.equal(result.asm.registration, "http://localhost:3000/api/auth/oauth2/register");
		assert.equal(result.asm.cimd, true, "claude.ai uses Client ID Metadata Documents when advertised");
		assert.ok((result.asm.auth as string[]).includes("none"), "public clients (claude.ai, Claude Code) are supported");
		assert.deepEqual(result.asm.scopes, ["study:read", "offline_access"]);
	});

	it("refuses requests without a valid, scoped, consented token for this endpoint", () => {
		const result = hosted(`${SETUP}
			const none = await rpc(null, "tools/list");
			const cookie = await rpc(await token(), "tools/list", {}, { cookie: "better-auth.session_token=x" });
			const garbage = await rpc("not-a-token", "tools/list");
			const otherAudience = await rpc(await token({ aud: "http://localhost:3000/api/other" }), "tools/list");
			const noScope = await rpc(await token({ scope: "openid" }), "tools/list");
			const expired = await rpc(await token({ exp: Math.floor(Date.now() / 1000) - 60 }), "tools/list");
			const noConsent = await rpc(await token({ sub: bob }), "tools/list");
			const ok = await rpc(await token(), "tools/list");
			console.log(JSON.stringify({
				none: [none.status, none.www], cookie: cookie.status, garbage: garbage.status, otherAudience: otherAudience.status,
				noScope: noScope.status, expired: expired.status, noConsent: noConsent.status,
				ok: ok.status, tools: (ok.data?.result?.tools ?? []).map((t) => [t.name, t.annotations?.readOnlyHint]),
			}));
		`, MCP_ON) as Record<string, unknown>;
		const [noneStatus, challenge] = result.none as [number, string];
		assert.equal(noneStatus, 401);
		assert.match(challenge, /resource_metadata="http:\/\/localhost:3000\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
		assert.equal(result.cookie, 400, "a browser session never stands in for a token");
		assert.equal(result.garbage, 401);
		assert.equal(result.otherAudience, 401, "tokens for another resource are refused");
		assert.equal(result.noScope, 403, "study:read is required");
		assert.equal(result.expired, 401);
		assert.equal(result.noConsent, 401, "a user who never allowed this client gets nothing");
		assert.equal(result.ok, 200);
		assert.deepEqual(result.tools, [
			["list_lessons", true], ["read_lesson", true], ["read_plan", true], ["list_topics", true],
			["read_topic", true], ["search_graph", true], ["list_files", true], ["read_file", true],
		]);
	});

	it("shows the token's user only their own data, as tools and as resources, and writes nothing", () => {
		const result = hosted(`${SETUP}
			const before = hashTree(path.join(config.SHARED_DATA_ROOT, "users"));
			const t = await token();
			const lessons = await call(t, "list_lessons");
			const ownLesson = await call(t, "read_lesson", { id: aliceData.chat });
			const bobLesson = await call(t, "read_lesson", { id: bobData.chat });
			const bobPlan = await call(t, "read_plan", { lessonId: bobData.chat });
			const topics = await call(t, "list_topics");
			const bobTopic = await call(t, "read_topic", { id: bobData.chat });
			const search = await call(t, "search_graph", { query: "photosynthesis" });
			const files = await call(t, "list_files");
			const ownFile = await call(t, "read_file", { path: "alice-notes.md" });
			const climb = await call(t, "read_file", { path: "../../" + bob + "/uploads/bob-notes.md" });
			const absolute = await call(t, "read_file", { path: path.join(bobData.uploads, "bob-notes.md") });
			const missing = await call(t, "read_file", { path: "nope.md" });
			const resources = await rpc(t, "resources/list");
			const templates = await rpc(t, "resources/templates/list");
			const readOwn = await rpc(t, "resources/read", { uri: "study://lesson/" + aliceData.chat });
			const readBob = await rpc(t, "resources/read", { uri: "study://lesson/" + bobData.chat });
			const after = hashTree(path.join(config.SHARED_DATA_ROOT, "users"));
			const uris = (resources.data?.result?.resources ?? []).map((r) => r.uri + " " + r.name).join("\\n");
			console.log(JSON.stringify({
				aliceChat: aliceData.chat, bobChat: bobData.chat,
				lessons: lessons.text, ownLesson: ownLesson.text, bobLesson: [bobLesson.isError, bobLesson.text], bobPlan: bobPlan.isError,
				topics: topics.text, bobTopic: bobTopic.isError, search: search.text, files: files.text, ownFile: ownFile.text,
				climb: [climb.isError, climb.text], absolute: [absolute.isError, absolute.text], missing: [missing.isError, missing.text],
				leaks: [climb.text, absolute.text, missing.text].some((m) => [config.SHARED_DATA_ROOT, fs.realpathSync.native(config.SHARED_DATA_ROOT), alice, bob].some((secret) => m.includes(secret))),
				uris, templates: (templates.data?.result?.resourceTemplates ?? []).map((t) => t.uriTemplate),
				readOwn: readOwn.data?.result?.contents?.[0]?.text ?? null, readBob: readBob.data?.error?.message ?? readBob.data?.result ?? null,
				unchanged: JSON.stringify(before) === JSON.stringify(after),
			}));
		`, MCP_ON) as Record<string, unknown>;
		const bobChat = result.bobChat as string;
		assert.match(result.lessons as string, /alice lesson/);
		assert.doesNotMatch(result.lessons as string, /bob/);
		assert.match(result.ownLesson as string, /^# alice lesson/);
		assert.deepEqual(result.bobLesson, [true, `No lesson with id "${bobChat}". Call list_lessons for the ids.`]);
		assert.equal(result.bobPlan, true);
		assert.match(result.topics as string, /alice lesson/);
		assert.doesNotMatch(result.topics as string, /bob/);
		assert.equal(result.bobTopic, true);
		assert.match(result.search as string, /alice fact/);
		assert.doesNotMatch(result.search as string, /bob/);
		assert.match(result.files as string, /alice-notes\.md/);
		assert.doesNotMatch(result.files as string, /bob/);
		assert.equal(result.ownFile, "# alice notes");
		assert.equal((result.climb as [boolean, string])[0], true, "no climbing out of uploads/");
		assert.doesNotMatch((result.climb as [boolean, string])[1], /bob notes/);
		assert.equal((result.absolute as [boolean, string])[0], true, "no absolute paths");
		assert.deepEqual(result.missing, [true, "No file at that path in your uploads. Call list_files for the paths."]);
		assert.equal(result.leaks, false, "file errors never show server paths or user ids");
		assert.doesNotMatch(result.uris as string, /bob/);
		assert.match(result.uris as string, /study:\/\/lesson\/.* alice lesson/);
		assert.match(result.uris as string, /study:\/\/topic\/.* alice lesson/);
		assert.match(result.uris as string, /study:\/\/file\/alice-notes\.md alice-notes\.md/);
		assert.deepEqual(result.templates, ["study://lesson/{id}", "study://plan/{id}", "study://topic/{id}", "study://file/{path}"]);
		assert.match(result.readOwn as string, /^# alice lesson/);
		assert.notEqual(result.readBob, null);
		assert.doesNotMatch(JSON.stringify(result.readBob), /bob lesson/);
		assert.equal(result.unchanged, true, "no tool or resource writes anything");
	});

	it("lists and disconnects only the user's own connections; a disconnect works at once", () => {
		const result = hosted(`${SETUP}
			const t = await token();
			const before = await rpc(t, "tools/list");
			const listed = await tenant.runAsTenant(tenant.tenantFor(config.SHARED_DATA_ROOT, alice), () => web.mcpConnectionsGet()).then((r) => r.json());
			const session = await ctx.internalAdapter.createSession(alice);
			await ctx.adapter.create({ model: "oauthRefreshToken", data: { token: "rt-alice", clientId: CLIENT, sessionId: session.id, userId: alice, scopes: ["study:read"], expiresAt: new Date(Date.now() + 3600e3), createdAt: new Date() } });
			const consentId = listed.connections[0]?.id;
			const byBob = await conns.disconnectMcpConnection(bob, consentId);
			const byAlice = await conns.disconnectMcpConnection(alice, consentId);
			const refreshLeft = await ctx.adapter.findMany({ model: "oauthRefreshToken", where: [{ field: "userId", value: alice }] });
			const after = await rpc(t, "tools/list");
			console.log(JSON.stringify({ before: before.status, url: listed.url, count: listed.connections.length, name: listed.connections[0]?.name, client: listed.connections[0]?.clientId === CLIENT, byBob, byAlice, refreshLeft: refreshLeft.length, after: after.status }));
		`, MCP_ON);
		assert.deepEqual(result, { before: 200, url: "http://localhost:3000/api/mcp", count: 1, name: "Test Client", client: true, byBob: false, byAlice: true, refreshLeft: 0, after: 401 });
	});

	it("runs the real sign-in flow: authorize, /connect, Allow, token, refresh; Deny and Disconnect end it", () => {
		const result = hosted(`${SETUP}
			const { serializeSignedCookie } = await import("better-call");
			const B = "http://localhost:3000";
			const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
			const session = await ctx.internalAdapter.createSession(alice);
			const cookie = (await serializeSignedCookie(ctx.authCookies.sessionToken.name, session.token, ctx.secret)).split(";")[0];
			const form = (body) => auth.handler(new Request(B + "/api/auth/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) }));
			const reg = await (await auth.handler(new Request(B + "/api/auth/oauth2/register", { method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) }))).json();
			const verifier = crypto.randomBytes(32).toString("base64url");
			const query = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: CALLBACK, scope: "study:read offline_access", state: "s1",
				code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: mcpResourceUrl() });
			const authorize = () => auth.handler(new Request(B + "/api/auth/oauth2/authorize?" + query, { headers: { cookie } }));
			const consent = async (accept, location) => (await auth.handler(new Request(B + "/api/auth/oauth2/consent", { method: "POST", headers: { cookie, "content-type": "application/json", origin: B },
				body: JSON.stringify({ accept, oauth_query: new URL(location, B).search.slice(1) }) }))).json();
			// Deny first: the client gets access_denied and no code.
			const denied = new URL((await consent(false, (await authorize()).headers.get("location"))).url);
			// Then Allow.
			const toConnect = (await authorize()).headers.get("location");
			const allowed = new URL((await consent(true, toConnect)).url);
			const tokens = await (await form({ grant_type: "authorization_code", code: allowed.searchParams.get("code"), redirect_uri: CALLBACK, client_id: reg.client_id, code_verifier: verifier, resource: mcpResourceUrl() })).json();
			const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
			const lessons = await call(tokens.access_token, "list_lessons");
			const refresh = () => form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: reg.client_id, resource: mcpResourceUrl() });
			const refreshed = await (await refresh()).json();
			const refreshedCall = await rpc(refreshed.access_token, "tools/list");
			const listed = await tenant.runAsTenant(tenant.tenantFor(config.SHARED_DATA_ROOT, alice), () => web.mcpConnectionsGet()).then((r) => r.json());
			const mine = listed.connections.find((c) => c.clientId === reg.client_id);
			await conns.disconnectMcpConnection(alice, mine.id);
			const afterRefresh = await refresh();
			const afterCall = await rpc(refreshed.access_token, "tools/list");
			console.log(JSON.stringify({
				connectPage: toConnect.split("?")[0], denied: [denied.origin + denied.pathname, denied.searchParams.get("error"), denied.searchParams.has("code")],
				allowed: [allowed.origin + allowed.pathname, allowed.searchParams.get("state")],
				token: [tokens.token_type, tokens.scope, typeof tokens.refresh_token], claims: [claims.iss, claims.aud, claims.sub === alice, claims.azp === reg.client_id],
				lessons: lessons.status === 200 && /alice lesson/.test(lessons.text) && !/bob/.test(lessons.text),
				refreshed: [typeof refreshed.access_token, refreshedCall.status], connectedName: mine.name,
				afterDisconnect: [afterRefresh.status >= 400, afterCall.status],
			}));
		`, MCP_ON);
		assert.deepEqual(result, {
			connectPage: "/connect",
			denied: ["https://claude.ai/api/mcp/auth_callback", "access_denied", false],
			allowed: ["https://claude.ai/api/mcp/auth_callback", "s1"],
			token: ["Bearer", "study:read offline_access", "string"],
			claims: ["http://localhost:3000/api/auth", "http://localhost:3000/api/mcp", true, true],
			lessons: true,
			refreshed: ["string", 200],
			connectedName: "Claude",
			afterDisconnect: [true, 401],
		});
	});

	it("open registration accepts only Claude's callbacks and localhost; others are refused", () => {
		const result = hosted(`
			const { hostedAuth } = await import(${mod("src", "server", "hosted-auth.ts")});
			const auth = await hostedAuth();
			const register = async (redirect_uris, extra = {}) => {
				const res = await auth.handler(new Request("http://localhost:3000/api/auth/oauth2/register", { method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ client_name: "Claude", client_uri: "https://claude.ai", redirect_uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], ...extra }) }));
				const body = await res.json().catch(() => ({}));
				return [res.status, body.error ?? null];
			};
			console.log(JSON.stringify({
				evil: await register(["https://evil.example/cb"]),
				mixed: await register(["https://claude.ai/api/mcp/auth_callback", "https://evil.example/cb"]),
				lookalike: await register(["http://localhost.evil.example/cb"]),
				userinfo: await register(["http://user@127.0.0.1:5555/cb"]),
				none: await register([]),
				claude: await register(["https://claude.ai/api/mcp/auth_callback"]),
				claudeCom: await register(["https://claude.com/api/mcp/auth_callback"]),
				loopback: await register(["http://127.0.0.1:53111/callback"]),
				localhost: await register(["http://localhost:8765/callback"]),
			}));
		`, MCP_ON) as Record<string, [number, string | null]>;
		for (const refused of ["evil", "mixed", "lookalike", "userinfo", "none"]) {
			assert.deepEqual(result[refused], [400, "invalid_redirect_uri"], refused);
		}
		for (const allowed of ["claude", "claudeCom", "loopback", "localhost"]) {
			assert.equal(result[allowed]![0], 201, `${allowed}: ${JSON.stringify(result[allowed])}`);
		}
	});

	it("never fetches a client metadata document from a private or loopback address", () => {
		const result = hosted(`
			const cimd = await import("@better-auth/cimd");
			console.log(JSON.stringify(["https://127.0.0.1/c.json", "https://localhost/c.json", "https://169.254.169.254/latest", "https://10.0.0.5/c.json", "https://claude.ai/oauth/mcp-oauth-client-metadata"].map((url) => cimd.validateClientIdUrl(url) === null)));
		`, MCP_ON);
		assert.deepEqual(result, [false, false, false, false, true]);
	});
});
