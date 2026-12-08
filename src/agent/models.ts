import {
	clampThinkingLevel,
	createModels,
	getSupportedThinkingLevels,
	type Api,
	type CacheRetention,
	type Model,
	type Models,
	type MutableModels,
	type Provider,
	type SimpleStreamOptions,
	type StreamFunction,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { lazyApi, lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type ModelRole } from "../../config.ts";
import { DEFAULT_THINKING_ORDER } from "../core/settings.ts";
import packageMetadata from "../../package.json" with { type: "json" };
import { capturePreparedBackgroundPayload } from "./background-capture.ts";
import { chatGPTModel } from "./chatgpt-bridge.ts";
import { chatGPTStream } from "./chatgpt-stream.ts";
import type { ChatGPTDispatchLifecycle } from "./chatgpt-request-cycle.ts";
import { createClaudeCodeProvider } from "./claude-code/provider.ts";
import { streamClaudeCode } from "./claude-code/stream.ts";
import { nativeSubscriptionId, nativeSubscriptionModel } from "./subscription-bridge.ts";
import { nativeSubscriptionStream } from "./subscription-stream.ts";

/** App identity is immutable and shared by Models and every native Agent.
 * Agent's default Pi attribution otherwise overrides the Models identity. */
export const APP_IDENTITY = Object.freeze({
	userAgent: Object.freeze({ custom: `learnharness/${packageMetadata.version}` }),
	attribution: Object.freeze({ name: packageMetadata.name, url: packageMetadata.homepage }),
});

/**
 * The one engine factory every agent's model comes from (the pi-ai swap,
 * docs/archive/pi-engine-swap.md). BYOK ALL THE WAY DOWN (owner, 2026-09-22):
 * there are no factory pins — every engine resolves from a RESOLVED SPEC
 * (the settings chain's output) and the one builder here wires it to
 * pi-ai's federated catalogs.
 *
 * An "engine" is the model + the stream function the agent loop runs on —
 * the two things a test fake replaces. Production engines resolve the model
 * from pi-ai's static catalogs and stream through the same Models
 * collection.
 */

export interface PiEngine {
	model: Model<Api>;
	streamFn: StreamFunction;
	/** The initially resolved (config-or-settings, CLAMPED) thinking level.
	 *  Custom streams re-resolve the original preference per operation. */
	level?: ThinkingLevel;
}

export type { ThinkingLevel };

// Route handlers can have separate module instances in Next.js. All of
// their collections see the same validated overlay without changing auth.
const CATALOG_KEY = Symbol.for("lh.model-catalog-overlay");
const catalogGlobal = globalThis as typeof globalThis & { [CATALOG_KEY]?: ReadonlyMap<string, readonly Model<Api>[]> };

export function setModelCatalogOverlay(models: ReadonlyMap<string, readonly Model<Api>[]>): void {
	catalogGlobal[CATALOG_KEY] = models;
}

function withCatalogOverlay(provider: Provider): Provider {
	return {
		...provider,
		getModels: () => {
			const extra = catalogGlobal[CATALOG_KEY]?.get(provider.id);
			return extra?.length ? [...provider.getModels(), ...extra] : provider.getModels();
		},
		getAllModels: () => {
			const base = provider.getAllModels?.() ?? provider.getModels();
			const extra = catalogGlobal[CATALOG_KEY]?.get(provider.id);
			return extra?.length ? [...base, ...extra] : base;
		},
	};
}

let collection: ReturnType<typeof createModels> | undefined;
interface ProviderSource {
	sync(models: MutableModels): void;
	isCustom(id: string): boolean;
}
let providerSource: ProviderSource | undefined;

/** Hosted mode (STUDY_HOSTED=1): who is asking, and that user's saved keys.
 * Injected by the server; the agent layer never imports the tenant scope or
 * the key store. Set, every collection resolves keys ONLY through it — never
 * from the server's process.env or its home-folder credential files. */
export interface ModelScope {
	/** The signed-in user's id, or undefined outside any request. */
	key(): string | undefined;
	/** That user's saved value for one provider env var name. */
	env(name: string): string | undefined;
	/** Fetch for the custom endpoint's model calls (hosted: public addresses
	 *  only, so a user-supplied base URL cannot reach the server's network). */
	customFetch?: typeof fetch;
}
const SCOPE_KEY = Symbol.for("lh.model-scope");
const TENANT_COLLECTIONS_KEY = Symbol.for("lh.model-tenant-collections");
const scopeGlobal = globalThis as typeof globalThis & {
	[SCOPE_KEY]?: ModelScope;
	[TENANT_COLLECTIONS_KEY]?: Map<string, MutableModels>;
};

export function configureModelScope(scope: ModelScope): void {
	scopeGlobal[SCOPE_KEY] = scope;
}

function tenantCollections(): Map<string, MutableModels> {
	return (scopeGlobal[TENANT_COLLECTIONS_KEY] ??= new Map());
}

/** Configuration IO is injected by the server; the agent never imports stores. */
export function configureProviderSource(source: ProviderSource): void {
	// Server module re-evaluation can replace the source while this collection
	// survives. Retire only the previous source's routes, not built-ins.
	if (providerSource) {
		for (const models of [collection, ...tenantCollections().values()]) {
			if (!models) continue;
			for (const provider of models.getProviders()) {
				if (providerSource.isCustom(provider.id)) models.deleteProvider(provider.id);
			}
		}
	}
	providerSource = source;
}

function registerBuiltins(models: MutableModels, withClaudeCode: boolean): void {
	for (const provider of builtinProviders()) {
		// Keep the native Bedrock implementation reachable by standalone tracing.
		// Pi's default Node-only loader hides this import from bundlers. Only
		// replace its lazy forwarding; preserve the native factory's auth/catalog.
		models.setProvider(withCatalogOverlay(provider.id === "amazon-bedrock"
			? { ...provider, ...lazyApi(() => import("@earendil-works/pi-ai/api/bedrock-converse-stream")) }
			: provider));
	}
	if (withClaudeCode) models.setProvider(createClaudeCodeProvider(streamClaudeCode));
}

/** One user's collection: built-in catalogs plus their own custom endpoint,
 * with auth read from their saved keys only. No Claude Code CLI provider. */
function tenantModels(scope: ModelScope, userId: string): MutableModels {
	const cache = tenantCollections();
	let models = cache.get(userId);
	if (!models) {
		models = createModels({
			identity: APP_IDENTITY,
			authContext: {
				async env(name) {
					// Re-read the scope per request: a key saved or removed mid-lesson
					// takes effect at the next model call, like the local env seam.
					if (scope.key() !== userId) return undefined;
					const value = scope.env(name);
					return typeof value === "string" && value.trim().length > 0 ? value : undefined;
				},
				// Never the server's ~/.aws, gcloud ADC or other credential files.
				async fileExists() { return false; },
			},
		});
		registerBuiltins(models, false);
		cache.set(userId, models);
	}
	return models;
}

/** The pi-ai Models collection — EVERY builtin provider's
 *  catalog (model slots wave, 2026-09-20): engines and the picker resolve
 *  against all of pi-ai's per-provider catalogs, so a settings slot can pin
 *  any native model id. Auth is resolved per request by pi-ai itself from
 *  the environment (the keys seam reflects file-saved keys into env), and
 *  a provider with no key simply fails its stream with "not configured" —
 *  honest, late, and unreachable through the picker, which gates on
 *  keyPresent.
 *
 *  Hosted mode: the signed-in user's own collection (see tenantModels).
 *  Outside a request (boot, catalog refresh) a shared keyless collection
 *  with no custom endpoint — its auth reads no one's keys. */
export function piModels() {
	const scope = scopeGlobal[SCOPE_KEY];
	// Fail closed: a hosted server must never build the env-authenticated
	// collection, which would read the server's own environment and files.
	if (!scope && process.env.STUDY_HOSTED === "1") throw new Error("Hosted model scope is not configured");
	if (scope) {
		const userId = scope.key();
		if (userId === undefined) {
			if (!collection) {
				collection = createModels({ identity: APP_IDENTITY, authContext: { async env() { return undefined; }, async fileExists() { return false; } } });
				registerBuiltins(collection, false);
			}
			return collection;
		}
		const models = tenantModels(scope, userId);
		providerSource?.sync(models);
		return models;
	}
	if (!collection) {
		collection = createModels({ identity: APP_IDENTITY });
		registerBuiltins(collection, true);
	}
	providerSource?.sync(collection);
	return collection;
}

/** OpenRouter API key (BYOK); tests never read this — they inject engines. */
export function openRouterApiKey(): string | undefined {
	return process.env.OPENROUTER_API_KEY || undefined;
}

/** A fully-resolved model pin — the shape every engine now comes from:
 *  the settings-resolution chain's output (role override → slot, or the
 *  chat's conversation chain). thinkingLevel is OPTIONAL: unset means
 *  the baked default resolves here (owner 2026-09-22) — the first entry
 *  of DEFAULT_THINKING_ORDER the model supports. */
export interface ResolvedModelSpec {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** The first entry of the baked default order the model supports (owner,
 *  2026-09-22). A non-reasoning model reports exactly ["off"], so the
 *  order walk lands there naturally. */
function defaultThinkingLevel(model: Model<Api>): ThinkingLevel {
	const supported = getSupportedThinkingLevels(model);
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

const GEMINI_SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Gemini 3+ requires a signature on the first function call of each model
 * step. Pi strips foreign signatures in `google-shared.js`; use Google's
 * documented migration sentinel, leaving parallel siblings and native
 * signatures untouched (including signatures on text or thinking parts).
 * https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
 */
export function ensureGeminiFunctionCallSignatures(payload: unknown): unknown {
	if (!isPlainRecord(payload) || !Array.isArray(payload.contents)) return payload;
	let contentsChanged = false;
	const nextContents = payload.contents.map((entry) => {
		if (!isPlainRecord(entry) || entry.role !== "model" || !Array.isArray(entry.parts)) return entry;
		const firstCall = entry.parts.findIndex((part) => isPlainRecord(part) && part.functionCall != null);
		if (firstCall === -1) return entry;
		const part = entry.parts[firstCall];
		if (typeof part.thoughtSignature === "string" && part.thoughtSignature.length > 0) return entry;
		const nextParts = entry.parts.slice();
		nextParts[firstCall] = { ...part, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE };
		contentsChanged = true;
		return { ...entry, parts: nextParts };
	});
	return contentsChanged ? { ...payload, contents: nextContents } : payload;
}

function withGoogleSignatureGuard(
	model: Model<Api>,
	requestOptions: SimpleStreamOptions,
): SimpleStreamOptions {
	if (model.api !== "google-generative-ai" && model.api !== "google-vertex") {
		return requestOptions;
	}
	// Gemini 2.5 and earlier do not require signatures. Moving aliases may
	// resolve to Gemini 3 or later; do not apply this repair to Gemma or other
	// models that merely share a Google transport.
	const id = model.id.toLowerCase();
	const major = id.match(/^gemini-(\d+)/)?.[1];
	if (!(major && Number(major) >= 3) && !/^gemini-(?:flash|flash-lite|pro)-latest$/.test(id)) {
		return requestOptions;
	}
	const callerOnPayload = requestOptions.onPayload;
	return {
		...requestOptions,
		onPayload: async (payload, targetModel) => {
			const replaced = await callerOnPayload?.(payload, targetModel);
			const prepared = replaced !== undefined ? replaced : payload;
			const repaired = ensureGeminiFunctionCallSignatures(prepared);
			// Background capture's caller hook sees the payload before repair.
			// Replace that diagnostic snapshot with the final prepared body.
			if (repaired !== prepared) capturePreparedBackgroundPayload(repaired, targetModel);
			return repaired;
		},
	};
}

/** The production engine for a RESOLVED spec (model slots wave,
 *  2026-09-20): provider-aware catalog lookup + thinking clamp. The API
 *  key is resolved by pi-ai itself from the environment per request (the
 *  keys seam reflects file-saved keys into env), so the engine never
 *  hardcodes OpenRouter's. */
export function piEngineForSpec(spec: ResolvedModelSpec, background: boolean | (() => boolean) = true, lifecycle?: ChatGPTDispatchLifecycle, cacheRetention?: () => CacheRetention | undefined): PiEngine {
	const models: Models = piModels();
	// Hosted mode: the user this engine was built for. Every request it sends
	// must run in that same user's scope (see streamFn).
	const owner = scopeGlobal[SCOPE_KEY]?.key();
	const nativeId = nativeSubscriptionId(spec.provider);
	const registeredModel = spec.provider === "chatgpt" ? chatGPTModel(spec.id) : nativeId ? nativeSubscriptionModel(spec.provider, spec.id) : models.getModel(spec.provider, spec.id);
	const custom = providerSource?.isCustom(spec.provider) ?? false;
	// Custom endpoint owners authorize image attempts independently of sparse
	// discovery metadata. Never promote the registered/catalog capabilities.
	const permitImages = (value: Model<Api>): Model<Api> => ({ ...value, input: ["text", "image"] });
	const model = custom && registeredModel ? permitImages(registeredModel) : registeredModel;
	if (!model) {
		throw new Error(`${spec.provider} catalog has no model ${spec.id}`);
	}
	// UNSET level → the baked default order (first entry the model
	// supports); SET level → pi's native nearest-clamp (model swaps keep
	// the user's intent and adapt honestly).
	const thinkingPreference = spec.thinkingLevel;
	const level = thinkingPreference
		? clampThinkingLevel(model, thinkingPreference)
		: defaultThinkingLevel(model);
	// A lesson's agent loop can stay alive through many tool calls. Remember
	// only that this is a custom route, never its configuration for that run.
	return {
		model,
		level,
		// The agent loop forwards state.thinkingLevel as `reasoning` (undefined
		// = off on pi-ai's scale). Built-ins keep the factory clamp; custom
		// requests re-resolve thinking against their current metadata below.
		streamFn: (requestModel, context, options) => {
			// Defense in depth (security review 2026-12-08): lookups below (custom
			// endpoint, settings, debug logs) read the CURRENT scope. If a request
			// ever runs in another user's scope, refuse before anything is sent.
			const scope = scopeGlobal[SCOPE_KEY];
			if (scope && scope.key() !== owner) {
				return lazyStream(requestModel, async () => { throw new Error("This model request ran outside its own account and was stopped."); });
			}
			// Read the slot preference for every operation, not just engine creation.
			// Unset adds NOTHING: native defaults/env and explicit caller options survive.
			const retention = cacheRetention?.();
			const requestOptions = {
				...options,
				...(retention !== undefined ? { cacheRetention: retention } : {}),
				reasoning: level === "off" ? undefined : level,
			};
			if (custom) {
				// Revalidate before EVERY upstream model operation, including later
				// tool-loop steps. Resolve thinking from the ORIGINAL preference (or
				// existing default order), not a previous metadata snapshot's clamp.
				// Pi retains the setup of an operation already in flight.
				const current = piModels();
				const currentModel = current.getModel(spec.provider, spec.id);
				if (!currentModel) return lazyStream(requestModel, async () => { throw new Error("The selected custom model is unavailable."); });
				const currentLevel = thinkingPreference
					? clampThinkingLevel(currentModel, thinkingPreference)
					: defaultThinkingLevel(currentModel);
				const customModel = permitImages(currentModel);
				const customFetch = scopeGlobal[SCOPE_KEY]?.customFetch;
				return current.streamSimple(
					customModel,
					context,
					{ ...requestOptions, reasoning: currentLevel === "off" ? undefined : currentLevel, ...(customFetch ? { fetch: customFetch } : {}) },
				);
			}
			const purpose = typeof background === "function" ? background : () => background;
			const stream = spec.provider === "chatgpt" ? chatGPTStream(purpose, lifecycle) : nativeId ? nativeSubscriptionStream(models.getProvider(nativeId)!, purpose, lifecycle) : models.streamSimple.bind(models);
			// Direct Anthropic auth is resolved per request. Keep full replay: Pi's
			// message-thread fingerprint does not include that rotating credential.
			const wireModel = requestModel.provider === "anthropic" && requestModel.api === "anthropic-messages"
				? { ...requestModel, compat: { ...requestModel.compat, supportsMessageThreads: false } }
				: requestModel;
			return stream(wireModel, context, withGoogleSignatureGuard(wireModel, requestOptions));
		},
	};
}

/** The LEGACY role entry point — BYOK made it an honest THROWER (owner,
 *  2026-09-22): no factory pins exist to fall back to, and this module
 *  cannot read settings (architecture law — the agent layer never
 *  imports the server layer). Production resolves the chain in
 *  chat-handler and ALWAYS injects engines; reaching this means a
 *  wiring bug, so it fails loudly instead of guessing a model. */
export function piEngineFor(role: ModelRole): PiEngine {
	throw new Error(
		`no configured model for role "${role}" — set your model slots (settings → models)`,
	);
}
