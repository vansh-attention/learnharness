import { claudeCodeInstallationResponse } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

/** Installation/version only; never reads auth status or makes a model request. */
async function GET_unscoped(request: Request) {
	return claudeCodeInstallationResponse(request);
}
export const GET = withTenant(GET_unscoped);
