/**
 * THE TENANT SCOPE (hosted mode, 2026-12-07). A hosted build (STUDY_HOSTED=1)
 * serves many signed-in users from one server; every request and every piece
 * of background work it starts runs inside one user's scope, and every
 * per-user path (config.ts) resolves from it. Outside hosted mode there is no
 * tenant and nothing here changes behaviour.
 *
 * AsyncLocalStorage carries the scope through awaits, timers and streams, so
 * work a request starts (a turn, a job) keeps its user after the response.
 * The instance is anchored on globalThis: Next compiles route modules
 * separately, and two copies of the store would lose the scope between them.
 *
 * This module must not import config.ts (config.ts imports it).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { configureTenantScope } from "../core/tenant-scope.ts";

export interface Tenant {
	/** Stable account id (the auth layer's user id). Path-safe by construction. */
	readonly userId: string;
	/** users/<userId>/ under the hosted data root: data/, auth.json, uploads/. */
	readonly root: string;
}

/** True when this server is the public multi-user build. Read once. */
export const HOSTED = process.env.STUDY_HOSTED === "1";

/** The Study MCP server (owner, 2026-12-08): hosted only, and off unless the
 *  server sets STUDY_MCP=1. When on, any signed-in user can connect their own
 *  Claude (OAuth) and read only their own data. */
export const MCP_ENABLED = HOSTED && process.env.STUDY_MCP === "1";

/** Hosted mode (owner, 2026-12-08): ONE server-wide cap on concurrent
 *  background model requests, shared by every user, so no user's settings may
 *  change it. Set by the server with STUDY_WORKER_CONCURRENCY; default 8. */
const HOSTED_WORKER_CONCURRENCY_DEFAULT = 8;
function parseWorkerConcurrency(raw: string | undefined): number | null {
	const value = raw?.trim();
	if (!value) return HOSTED_WORKER_CONCURRENCY_DEFAULT;
	const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
export function hostedWorkerConcurrencyProblems(env: NodeJS.ProcessEnv = process.env): string[] {
	return parseWorkerConcurrency(env.STUDY_WORKER_CONCURRENCY) === null
		? ["STUDY_WORKER_CONCURRENCY must be a positive whole number (or unset for 8)"]
		: [];
}
export function hostedWorkerConcurrency(env: NodeJS.ProcessEnv = process.env): number {
	const value = parseWorkerConcurrency(env.STUDY_WORKER_CONCURRENCY);
	if (value === null) throw new RangeError(hostedWorkerConcurrencyProblems(env)[0]);
	return value;
}

const anchor = globalThis as typeof globalThis & { __studyTenantScope?: AsyncLocalStorage<Tenant> };
const scope = (anchor.__studyTenantScope ??= new AsyncLocalStorage<Tenant>());

// Core/agent registries and the event bus partition by this (core/tenant-scope.ts).
if (HOSTED) configureTenantScope(() => scope.getStore()?.userId);

/** A user id that is safe as a single path segment. */
export function isTenantId(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/** The folder that holds every user's records: <hosted data root>/users. */
export function tenantsDirectory(hostedRoot: string): string {
	return path.join(/* turbopackIgnore: true */ hostedRoot, "users");
}

/** Build a tenant for `userId` under `hostedRoot`. Throws on an unsafe id. */
export function tenantFor(hostedRoot: string, userId: string): Tenant {
	if (!isTenantId(userId)) throw new Error("Invalid tenant id");
	return { userId, root: path.join(/* turbopackIgnore: true */ tenantsDirectory(hostedRoot), userId) };
}

/** Run `fn` as `tenant`; everything it starts (awaits, timers) keeps the scope. */
export function runAsTenant<T>(tenant: Tenant, fn: () => T): T {
	return scope.run(tenant, fn);
}

/** The current tenant, or undefined outside any request scope. */
export function currentTenant(): Tenant | undefined {
	return scope.getStore();
}

export class TenantMissingError extends Error {
	constructor() {
		super("No signed-in user for this operation");
		this.name = "TenantMissingError";
	}
}

/** The current tenant; throws when there is none (hosted mode fails closed). */
export function requireTenant(): Tenant {
	const tenant = scope.getStore();
	if (!tenant) throw new TenantMissingError();
	return tenant;
}

/** A process-wide registry key that cannot collide across users. Outside
 *  hosted mode it is the id unchanged, so local behaviour is untouched. */
export function tenantKey(id: string): string {
	if (!HOSTED) return id;
	return `${requireTenant().userId}:${id}`;
}
