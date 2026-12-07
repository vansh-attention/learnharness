import { notFound, redirect } from "next/navigation";
import { ACTIVE_BRAND, PRODUCT_NAME } from "@/src/core";
import { HOSTED } from "@/src/server/tenant";
import { pageTenant } from "@/src/server/hosted-route";
import { SignInCard } from "@/components/sign-in-card";

export const dynamic = "force-dynamic";
export const metadata = { title: `Sign in · ${PRODUCT_NAME}` };

/** Hosted mode's only signed-out page. Already signed in: straight home. */
export default async function SignInPage() {
	if (!HOSTED) notFound();
	if (await pageTenant()) redirect("/");
	return (
		<SignInCard
			productName={PRODUCT_NAME}
			college={ACTIVE_BRAND?.college ?? null}
			greeting={ACTIVE_BRAND?.greeting ?? `Welcome to ${PRODUCT_NAME}`}
			tagline={ACTIVE_BRAND?.tagline ?? "Learn anything at your own pace."}
			heroSrc={ACTIVE_BRAND?.heroSrc ?? null}
			logoSrc={ACTIVE_BRAND?.logoSrc ?? null}
		/>
	);
}
