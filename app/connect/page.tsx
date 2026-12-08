import { notFound, redirect } from "next/navigation";
import { PRODUCT_NAME } from "@/src/core";
import { MCP_ENABLED, pageTenant } from "@/src/server";
import { ConnectCard } from "@/components/connect-card";

export const dynamic = "force-dynamic";
export const metadata = { title: `Connect to ${PRODUCT_NAME}` };

/** The MCP consent page (hosted, STUDY_MCP=1; owner 2026-12-08). Better Auth
 *  sends a signed-in user here when their Claude asks for read access. The
 *  query is Better Auth's signed request: the card shows its redirect_uri as
 *  where access goes, and Allow/Deny post that same signed query back, so a
 *  tampered URL cannot consent to anything. */
export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	if (!MCP_ENABLED) notFound();
	if (!(await pageTenant())) redirect("/sign-in");
	const query = await searchParams;
	const clientId = query.client_id;
	const redirectUri = query.redirect_uri;
	if (typeof clientId !== "string" || !clientId || typeof redirectUri !== "string" || !redirectUri) notFound();
	return <ConnectCard productName={PRODUCT_NAME} clientId={clientId} redirectUri={redirectUri} />;
}
