/** PR #62's single custom endpoint: discover/manual connect, offline pins,
 * and disconnect. Host boundaries and mutations live behind the server barrel. */
import { customProviderGet, customProviderMutation } from "@/src/server";
import { withTenant } from "@/src/server/hosted-route";

export const dynamic = "force-dynamic";
export const GET = withTenant(customProviderGet);
export const POST = withTenant(customProviderMutation);
export const PATCH = withTenant(customProviderMutation);
export const DELETE = withTenant(customProviderMutation);
