"use client";

/**
 * The hosted sign-in card (hosted mode, 2026-12-07): the brand's welcome and
 * one "Continue with Google" button. Google is the only sign-in (owner
 * decision); Better Auth runs the OAuth round trip and returns to "/".
 *
 * Connecting Claude (MCP, 2026-12-08): when this page was opened by the MCP
 * sign-in, its URL carries a signed OAuth request; the OAuth provider client
 * plugin sends it along with the Google sign-in, and after sign-in Better
 * Auth continues that request (to /connect) instead of going home.
 */
import { useState } from "react";
import { createAuthClient } from "better-auth/react";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

const authClient = createAuthClient({ plugins: [oauthProviderClient()] });

export function SignInCard({ productName, college, greeting, tagline, heroSrc, logoSrc }: {
	productName: string;
	college: string | null;
	greeting: string;
	tagline: string;
	heroSrc: string | null;
	logoSrc: string | null;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function signIn() {
		setBusy(true);
		setError(null);
		try {
			const result = await authClient.signIn.social({ provider: "google", callbackURL: "/" });
			if (result.error) throw new Error(result.error.message ?? "Sign-in failed");
		} catch {
			setError("Google sign-in could not start. Try again.");
			setBusy(false);
		}
	}

	return (
		<main data-testid="sign-in" className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
			<div className="flex w-full max-w-md flex-col items-center gap-3 text-center">
				{heroSrc ? (
					// eslint-disable-next-line @next/next/no-img-element
					<img src={heroSrc} alt="" aria-hidden="true" draggable={false} className="h-32 w-auto" />
				) : logoSrc ? (
					// eslint-disable-next-line @next/next/no-img-element
					<img src={logoSrc} alt="" aria-hidden="true" draggable={false} className="size-16" />
				) : null}
				{college ? <p data-testid="brand-badge" className="rounded-md border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground">{college}</p> : null}
				<h1 className="font-title text-3xl text-foreground">{greeting}</h1>
				<p className="max-w-sm text-sm text-muted-foreground">{tagline}</p>
				<button
					type="button"
					data-slot="button"
					data-variant="default"
					data-testid="sign-in-google"
					disabled={busy}
					onClick={() => void signIn()}
					className="mt-4 inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity disabled:opacity-60"
				>
					<GoogleMark />
					{busy ? "Opening Google…" : "Continue with Google"}
				</button>
				{error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
				<p className="mt-4 max-w-sm text-xs text-muted-foreground">
					{productName} uses your own AI provider keys or subscriptions. Your sessions, notes and keys are stored for your account only.
				</p>
			</div>
		</main>
	);
}

function GoogleMark() {
	return (
		<svg aria-hidden="true" viewBox="0 0 18 18" className="size-4">
			<path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
			<path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
			<path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33Z" />
			<path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
		</svg>
	);
}
