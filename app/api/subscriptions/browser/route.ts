import { subscriptionBrowserResponse } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = withTenant(subscriptionBrowserResponse);
export const POST = withTenant(subscriptionBrowserResponse);
