/**
 * THE STUDY MCP SERVER (owner, 2026-12-08): a signed-in user's own Claude
 * (claude.ai connector, Claude Desktop, Claude Code) reads that user's Study
 * data over MCP. Hosted only, off unless STUDY_MCP=1 (tenant.ts MCP_ENABLED).
 *
 * READ ONLY BY CONSTRUCTION: every tool and resource below calls an existing
 * reader (chat store, graph core, the uploads/-confined file guard) and no
 * writer; no model is ever called. Each piece of data is offered twice, as a
 * tool Claude can call itself and as a resource the user can attach as
 * context.
 *
 * THE USER IS THE TOKEN'S SUBJECT: the route (app/api/mcp) verifies the
 * OAuth access token (requireMcpAuth: signature, issuer, audience = this
 * endpoint, expiry, study:read) and passes its `sub` here. Every callback is
 * bound to that user's tenant explicitly, not inherited from whatever async
 * context happens to run it, so a callback can never read another user's
 * folder.
 */
import fs from "node:fs";
import path from "node:path";
import { McpServer, ResourceTemplate, createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SHARED_DATA_ROOT } from "../../../config.ts";
import { sessionMarkdown } from "../../core/session-markdown.ts";
import { derivePlanStatusesLh, derivedNodeStatus } from "../../core/contracts/plan.ts";
import { getGraph, graphSessionIndex, graphSessionPropositions } from "../../core/graph.ts";
import { PRODUCT_NAME } from "../../core/brand.ts";
import { resolvePolicy, setFileAccessPolicy, setSourceHome } from "../../agent/tools/file-access.ts";
import { isBinaryFile, resolveSourcePath, walkFiles } from "../../agent/tools/fs-shared.ts";
import { fileAccessPolicy, hostedSourceHome } from "../file-access.ts";
import { stores } from "../stores.ts";
import { HOSTED, runAsTenant, tenantFor, type Tenant } from "../tenant.ts";

// The same uploads/-only file policy the hosted chat agent uses (chat-handler.ts).
if (HOSTED) {
	setFileAccessPolicy(fileAccessPolicy);
	setSourceHome(hostedSourceHome);
}

/** Text returned to the client is capped; larger documents end with a note. */
export const MCP_MAX_TEXT = 200_000;
const MAX_LISTED_FILES = 500;
const MAX_SEARCH_RESULTS = 20;

function capped(text: string): string {
	if (text.length <= MCP_MAX_TEXT) return text;
	return `${text.slice(0, MCP_MAX_TEXT)}\n\n[Truncated: showing the first ${MCP_MAX_TEXT.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters.]`;
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function text(value: string) {
	return { content: [{ type: "text" as const, text: capped(value) }] };
}

function failure(message: string) {
	return { content: [{ type: "text" as const, text: message }], isError: true };
}

// ─── Readers (each one a pure read for the current tenant) ──────────────────

function lessonUri(id: string): string { return `study://lesson/${encodeURIComponent(id)}`; }
function planUri(id: string): string { return `study://plan/${encodeURIComponent(id)}`; }
function topicUri(id: string): string { return `study://topic/${encodeURIComponent(id)}`; }
function fileUri(relative: string): string { return `study://file/${encodeURIComponent(relative)}`; }

function lessonList(): string {
	const lessons = stores.chatStore.listChats();
	if (lessons.length === 0) return "No lessons yet.";
	const lines = lessons.map((lesson, index) =>
		`${index + 1}. ${lesson.title} (${lesson.kind}, ${lesson.messageCount} message${lesson.messageCount === 1 ? "" : "s"}, updated ${lesson.updatedAt}) — id: ${lesson.id}`);
	return `${lessons.length} lesson(s), most recent first:\n${lines.join("\n")}`;
}

function lessonText(id: string): string | null {
	let record;
	try { record = stores.chatStore.getChat(id); } catch { return null; }
	if (!record) return null;
	return sessionMarkdown(record.messages, { title: record.title, anchors: false });
}

function planText(id: string): string | null {
	let record;
	try { record = stores.chatStore.getChat(id); } catch { return null; }
	if (!record) return null;
	const tree = record.tree;
	if (!tree || tree.nodes.length === 0) return `# Plan: ${record.title}\n\nThis lesson has no plan yet.`;
	const statuses = derivePlanStatusesLh(tree, record.messages);
	const prerequisites = new Map<string, string[]>();
	for (const edge of tree.edges) prerequisites.set(edge.to, [...(prerequisites.get(edge.to) ?? []), edge.from]);
	const titles = new Map(tree.nodes.map((node) => [node.id, node.title]));
	const lines = tree.nodes.map((node) => {
		const status = derivedNodeStatus(statuses, node.id);
		const needs = (prerequisites.get(node.id) ?? []).map((from) => titles.get(from) ?? from);
		return [
			`- **${node.title}** (${status}) — id: ${node.id}`,
			node.summary ? `  ${node.summary}` : null,
			needs.length ? `  Builds on: ${needs.join(", ")}` : null,
		].filter(Boolean).join("\n");
	});
	return `# Plan: ${record.title}\n\nStatus: "current" is where the lesson is now, "visited" was covered, "upcoming" is still ahead.\n\n${lines.join("\n")}`;
}

function topicList(): string {
	const sessions = graphSessionIndex(stores);
	if (sessions.length === 0) return "The knowledge graph is empty: no lesson or notes file has added facts yet.";
	const lines = sessions.map((s, index) => `${index + 1}. ${s.name} (${s.kind === "chat" ? "lesson" : "notes file"}, ${s.propositions} fact${s.propositions === 1 ? "" : "s"}) — id: ${s.id}`);
	return `${sessions.length} topic(s) in the knowledge graph:\n${lines.join("\n")}`;
}

function topicText(id: string): string | null {
	const session = graphSessionIndex(stores).find((entry) => entry.id === id);
	if (!session) return null;
	const nodes = new Map(getGraph(stores.graphStore).nodes.map((node) => [node.id, node]));
	const facts = graphSessionPropositions(stores, id).map((p) => `- **${p.name}**: ${nodes.get(p.nodeId)?.statement ?? ""}`);
	return `# ${session.name}\n\n${facts.length} fact(s) first learned here:\n\n${facts.join("\n")}`;
}

function graphSearch(query: string): string {
	const words = query.toLowerCase().split(/\W+/).filter((word) => word.length > 1);
	if (words.length === 0) return "Give at least one search word.";
	const names = new Map(graphSessionIndex(stores).map((s) => [s.id, s.name]));
	const scored = getGraph(stores.graphStore).nodes.flatMap((node) => {
		const haystack = [node.name, node.statement, ...node.aliases].join(" ").toLowerCase();
		const score = words.filter((word) => haystack.includes(word)).length;
		return score > 0 ? [{ node, score }] : [];
	}).sort((a, b) => b.score - a.score || (a.node.id < b.node.id ? -1 : 1)).slice(0, MAX_SEARCH_RESULTS);
	if (scored.length === 0) return `No facts match "${query}".`;
	const lines = scored.map(({ node }) => {
		const born = node.provenance[0]?.chatId;
		const where = born ? ` (from: ${names.get(born) ?? born})` : "";
		return `- **${node.name}**${where}: ${node.statement}`;
	});
	return `${scored.length} matching fact(s):\n${lines.join("\n")}`;
}

/** The user's uploads/ folder and its file policy, resolved per call. */
function uploadsRoot() {
	const root = hostedSourceHome();
	return { root, policy: resolvePolicy({ restricted: true, folders: [root] }) };
}

async function fileList(): Promise<string[]> {
	const { root, policy } = uploadsRoot();
	// walkFiles reports real paths, so name files relative to the real root: a
	// symlinked or short-named data folder must not turn into "../../…" paths
	// that show the server's own folders.
	let realRoot: string;
	try { realRoot = fs.realpathSync.native(/* turbopackIgnore: true */ root); } catch { return []; }
	const files: string[] = [];
	await walkFiles(root, (filePath) => {
		const relative = path.relative(realRoot, filePath);
		if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return true;
		files.push(relative.split(path.sep).join("/"));
		return files.length < MAX_LISTED_FILES;
	}, undefined, { policy });
	return files.sort();
}

/** A file error whose message is safe to show the client. Every other error
 *  (Node's, the path guard's) names server paths or the user's id, so it is
 *  mapped to a fixed message (security review, 2026-12-08). */
class FileReadError extends Error {}

function safeFileError(error: unknown): FileReadError {
	if (error instanceof FileReadError) return error;
	const code = (error as NodeJS.ErrnoException | null)?.code;
	if (code === "ENOENT" || code === "ENOTDIR") return new FileReadError("No file at that path in your uploads. Call list_files for the paths.");
	if (error instanceof Error && error.message.startsWith("Access denied")) return new FileReadError("That path is outside your uploads.");
	return new FileReadError("That file can't be read.");
}

async function fileText(relative: string): Promise<string> {
	try {
		const { root, policy } = uploadsRoot();
		if (path.isAbsolute(relative) || relative.startsWith("~")) throw new FileReadError("Give a path inside your uploads, like notes/week1.md.");
		const absolute = resolveSourcePath(path.join(root, relative), policy);
		const stat = fs.statSync(/* turbopackIgnore: true */ absolute);
		if (!stat.isFile()) throw new FileReadError("That path is not a file.");
		if (await isBinaryFile(absolute)) throw new FileReadError("That file is not text, so it can't be read here.");
		return fs.readFileSync(/* turbopackIgnore: true */ absolute, "utf8");
	} catch (error) {
		throw safeFileError(error);
	}
}

// ─── The server ─────────────────────────────────────────────────────────────

/** One fresh MCP server bound to `tenant`. Every callback re-enters the
 *  tenant scope itself (see the header). */
export function studyMcpServer(tenant: Tenant): McpServer {
	const as = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => runAsTenant(tenant, () => fn(...args));
	const server = new McpServer(
		{ name: "study", title: PRODUCT_NAME, version: "1.0.0" },
		{
			instructions:
				`${PRODUCT_NAME} is the user's own learning app. These tools and resources READ the user's lessons, ` +
				"lesson plans, knowledge graph (facts the user has learned) and uploaded files. Nothing here changes their data.",
		},
	);

	server.registerTool("list_lessons", {
		title: "List lessons",
		description: "List the user's Study lessons (most recent first) with their ids. Use an id with read_lesson or read_plan.",
		annotations: READ_ONLY,
	}, as(() => text(lessonList())));

	server.registerTool("read_lesson", {
		title: "Read a lesson",
		description: "Read one lesson's full conversation as markdown: the learner's messages, the teaching, and quiz questions with the learner's answers.",
		inputSchema: z.object({ id: z.string().describe("Lesson id from list_lessons") }),
		annotations: READ_ONLY,
	}, as(({ id }: { id: string }) => {
		const lesson = lessonText(id);
		return lesson === null ? failure(`No lesson with id "${id}". Call list_lessons for the ids.`) : text(lesson);
	}));

	server.registerTool("read_plan", {
		title: "Read a lesson plan",
		description: "Read a lesson's plan: its topics in order, what each builds on, and which are current, covered or still ahead.",
		inputSchema: z.object({ lessonId: z.string().describe("Lesson id from list_lessons") }),
		annotations: READ_ONLY,
	}, as(({ lessonId }: { lessonId: string }) => {
		const plan = planText(lessonId);
		return plan === null ? failure(`No lesson with id "${lessonId}". Call list_lessons for the ids.`) : text(plan);
	}));

	server.registerTool("list_topics", {
		title: "List knowledge-graph topics",
		description: "List the topics in the user's knowledge graph: each lesson or notes file that added facts, with how many. Use an id with read_topic.",
		annotations: READ_ONLY,
	}, as(() => text(topicList())));

	server.registerTool("read_topic", {
		title: "Read a topic",
		description: "Read the facts the user first learned in one topic (a lesson or notes file), each with its full statement.",
		inputSchema: z.object({ id: z.string().describe("Topic id from list_topics") }),
		annotations: READ_ONLY,
	}, as(({ id }: { id: string }) => {
		const topic = topicText(id);
		return topic === null ? failure(`No topic with id "${id}". Call list_topics for the ids.`) : text(topic);
	}));

	server.registerTool("search_graph", {
		title: "Search the knowledge graph",
		description: `Search every fact in the user's knowledge graph by keywords; returns up to ${MAX_SEARCH_RESULTS} best matches with the topic each came from.`,
		inputSchema: z.object({ query: z.string().min(1).max(500).describe("Keywords to look for") }),
		annotations: READ_ONLY,
	}, as(({ query }: { query: string }) => text(graphSearch(query))));

	server.registerTool("list_files", {
		title: "List uploaded files",
		description: "List the files the user uploaded to Study (paths relative to their uploads folder). Use a path with read_file.",
		annotations: READ_ONLY,
	}, as(async () => {
		const files = await fileList();
		return text(files.length ? `${files.length} file(s):\n${files.map((f) => `- ${f}`).join("\n")}` : "No uploaded files yet.");
	}));

	server.registerTool("read_file", {
		title: "Read an uploaded file",
		description: "Read one uploaded text file. Only files inside the user's uploads can be read.",
		inputSchema: z.object({ path: z.string().min(1).max(1024).describe("Path from list_files") }),
		annotations: READ_ONLY,
	}, as(async ({ path: relative }: { path: string }) => {
		try { return text(await fileText(relative)); }
		catch (error) { return failure(safeFileError(error).message); }
	}));

	// Resources: the same data, attachable as context by the user.
	server.registerResource("lesson", new ResourceTemplate("study://lesson/{id}", {
		list: as(() => ({ resources: stores.chatStore.listChats().map((l) => ({ uri: lessonUri(l.id), name: l.title, mimeType: "text/markdown", description: `${PRODUCT_NAME} lesson, updated ${l.updatedAt}` })) })),
	}), { title: "Lesson", description: "A lesson's full conversation", mimeType: "text/markdown" }, as((uri: URL, vars: Record<string, string | string[]>) => {
		const id = decodeURIComponent(String(vars.id));
		const lesson = lessonText(id);
		if (lesson === null) throw new Error(`No lesson with id "${id}".`);
		return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: capped(lesson) }] };
	}));

	server.registerResource("plan", new ResourceTemplate("study://plan/{id}", {
		list: as(() => ({ resources: stores.chatStore.listChats().flatMap((l) => {
			const record = stores.chatStore.getChat(l.id);
			return record?.tree?.nodes.length ? [{ uri: planUri(l.id), name: `Plan: ${l.title}`, mimeType: "text/markdown" }] : [];
		}) })),
	}), { title: "Lesson plan", description: "A lesson's plan and progress", mimeType: "text/markdown" }, as((uri: URL, vars: Record<string, string | string[]>) => {
		const id = decodeURIComponent(String(vars.id));
		const plan = planText(id);
		if (plan === null) throw new Error(`No lesson with id "${id}".`);
		return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: capped(plan) }] };
	}));

	server.registerResource("topic", new ResourceTemplate("study://topic/{id}", {
		list: as(() => ({ resources: graphSessionIndex(stores).map((s) => ({ uri: topicUri(s.id), name: s.name, mimeType: "text/markdown", description: `${s.propositions} fact(s)` })) })),
	}), { title: "Knowledge-graph topic", description: "The facts learned in one lesson or notes file", mimeType: "text/markdown" }, as((uri: URL, vars: Record<string, string | string[]>) => {
		const id = decodeURIComponent(String(vars.id));
		const topic = topicText(id);
		if (topic === null) throw new Error(`No topic with id "${id}".`);
		return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: capped(topic) }] };
	}));

	server.registerResource("file", new ResourceTemplate("study://file/{path}", {
		list: as(async () => ({ resources: (await fileList()).map((f) => ({ uri: fileUri(f), name: f })) })),
	}), { title: "Uploaded file", description: "A text file from the user's uploads" }, as(async (uri: URL, vars: Record<string, string | string[]>) => {
		const relative = decodeURIComponent(String(vars.path));
		return { contents: [{ uri: uri.href, mimeType: "text/plain", text: capped(await fileText(relative)) }] };
	}));

	return server;
}

// ─── HTTP face ──────────────────────────────────────────────────────────────

let handler: McpHttpHandler | undefined;

/** Serve one verified MCP request for user `userId` (the token's subject).
 *  The factory runs per request and receives the user through authInfo. */
export function serveStudyMcp(request: Request, userId: string, clientId: string, scopes: string[]): Promise<Response> {
	const tenant = tenantFor(SHARED_DATA_ROOT, userId);
	handler ??= createMcpHandler((ctx) => {
		const owner = ctx.authInfo?.extra?.userId;
		if (typeof owner !== "string") throw new Error("MCP request without a verified user");
		return studyMcpServer(tenantFor(SHARED_DATA_ROOT, owner));
	}, { legacy: "stateless", onerror: (error) => console.error("[mcp]", error.message) });
	return runAsTenant(tenant, () => handler!.fetch(request, {
		authInfo: { token: "", clientId, scopes, extra: { userId } },
	}));
}
