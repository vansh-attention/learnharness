import { claudeCodeInstallationResponse } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

/** Installation/version only; never reads auth status or makes a model request.
 *  Hosted mode: the server's CLI is not offered to users at all. */
async function GET_unscoped(request: Request) {
	if (process.env.STUDY_HOSTED === "1") return Response.json({ error: "Claude Code is not available on the hosted site." }, { status: 404 });
	return claudeCodeInstallationResponse(request);
}
export const GET = withTenant(GET_unscoped);
