/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		if (process.env.STUDY_HOSTED === "1") {
			// Refuse to serve a public site that is misconfigured: missing sign-in
			// settings, or a provider key every user would share.
			const { hostedAuthConfigProblems } = await import("./src/server/hosted-auth.ts");
			const { sealingSecretProblems } = await import("./src/store/sealed-file.ts");
			const { hostedWorkerConcurrencyProblems } = await import("./src/server/tenant.ts");
			const problems = [...hostedAuthConfigProblems(process.env), ...sealingSecretProblems(process.env), ...hostedWorkerConcurrencyProblems(process.env)];
			if (problems.length) throw new Error(`Hosted mode refuses to start: ${problems.join("; ")}`);
			const { assertNoServerProviderKeys } = await import("./src/server/keys.ts");
			assertNoServerProviderKeys();
		}
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
