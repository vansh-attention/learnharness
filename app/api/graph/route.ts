import { graphView } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

/**
 * The home graph view's data endpoint (W4; vision §1 "Home page") — thin
 * transport: the server entry (src/server/graph.ts) returns nodes, edges,
 * session provenance, and per-session understanding observations.
 */

export const dynamic = "force-dynamic";

async function GET_unscoped() {
	return Response.json(graphView());
}
export const GET = withTenant(GET_unscoped);
