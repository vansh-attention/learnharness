/**
 * One durable side conversation. GET attaches to its current answer (also
 * after reload); PATCH changes window visibility. Closing never deletes it.
 */
import { parseSideOpenInput, SideChatInputError } from "@/src/core";
import { sideChats } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

type Ctx = { params: Promise<{ id: string; threadId: string }> };

async function PATCH_unscoped(request: Request, ctx: Ctx): Promise<Response> {
	const { id, threadId } = await ctx.params;
	let open: boolean;
	try {
		open = parseSideOpenInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof SideChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	const result = sideChats.setOpen(id, threadId, open);
	if (result === "unknown-chat") return Response.json({ error: "Unknown chat" }, { status: 404 });
	if (result === "unknown-thread") return Response.json({ error: "Unknown side thread" }, { status: 404 });
	return Response.json({ thread: result });
}

async function GET_unscoped(_req: Request, ctx: Ctx): Promise<Response> {
	const { id, threadId } = await ctx.params;
	return sideChats.watch(id, threadId);
}
export const PATCH = withTenant(PATCH_unscoped);
export const GET = withTenant(GET_unscoped);
