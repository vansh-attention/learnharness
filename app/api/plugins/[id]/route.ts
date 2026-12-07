import { pluginTransport } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function PUT_unscoped(request: Request, context: { params: Promise<{ id: string }> }) {
	return pluginTransport.setEnabled((await context.params).id, request);
}
export const PUT = withTenant(PUT_unscoped);
