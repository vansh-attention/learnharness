import { communityPluginCatalog } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function GET_unscoped(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.readme((await context.params).id, request);
}
async function POST_unscoped(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.install((await context.params).id, request);
}
async function DELETE_unscoped(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.uninstall((await context.params).id, request);
}
export const GET = withTenant(GET_unscoped);
export const POST = withTenant(POST_unscoped);
export const DELETE = withTenant(DELETE_unscoped);
