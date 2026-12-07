import { communityPluginCatalog } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function GET_unscoped(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.readmeImage((await context.params).id, request);
}
export const GET = withTenant(GET_unscoped);
