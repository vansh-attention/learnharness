/**
 * Per-user partitioning of process-wide state for hosted mode
 * (STUDY_HOSTED=1). Core and agent modules may not import the server's tenant
 * scope, so the server injects "who is asking" here (src/server/tenant.ts does
 * it at load). Outside hosted mode nothing is injected and every helper below
 * behaves exactly like the plain Map/Set it replaces.
 *
 * Hosted mode fails closed: touching a scoped registry with no signed-in user
 * in scope throws, rather than reading or writing a shared slot.
 *
 * No Node-only imports: core modules also reach the client bundle.
 */

type ScopeKeyFn = () => string | undefined;
const SCOPE_FN = Symbol.for("lh.tenant-scope-key");
const g = globalThis as typeof globalThis & { [SCOPE_FN]?: ScopeKeyFn };

/** Server wiring only: how to read the signed-in user's id. */
export function configureTenantScope(fn: ScopeKeyFn): void {
	g[SCOPE_FN] = fn;
}

function hostedProcess(): boolean {
	return typeof process !== "undefined" && process.env?.STUDY_HOSTED === "1";
}

/** Is per-user partitioning in force? A hosted process with no wiring yet
 *  is an ordering bug and throws instead of sharing state. */
export function tenantScoped(): boolean {
	if (g[SCOPE_FN]) return true;
	if (hostedProcess()) throw new Error("Hosted tenant scope is not configured");
	return false;
}

/** The signed-in user's id (hosted), or undefined (local, or no user). */
export function currentScopeKey(): string | undefined {
	return tenantScoped() ? g[SCOPE_FN]!() : undefined;
}

function requireScopeKey(): string {
	const key = currentScopeKey();
	if (key === undefined) throw new Error("No signed-in user for this operation");
	return key;
}

const SEP = "\u0001";

/** A Map<string, V> partitioned by user in hosted mode. Keys and iteration
 *  are the current user's only; another user's entries are invisible. */
class ScopedMap<V> implements Map<string, V> {
	readonly #inner = new Map<string, V>();
	readonly [Symbol.toStringTag] = "ScopedMap";

	#key(key: string): string {
		return tenantScoped() ? `${requireScopeKey()}${SEP}${key}` : key;
	}
	*#own(): IterableIterator<[string, V]> {
		if (!tenantScoped()) { yield* this.#inner; return; }
		const prefix = `${requireScopeKey()}${SEP}`;
		for (const [key, value] of this.#inner) if (key.startsWith(prefix)) yield [key.slice(prefix.length), value];
	}

	get size(): number { let n = 0; for (const _ of this.#own()) n++; return n; }
	/** Every user's entries (capacity accounting only; never exposes keys). */
	get totalSize(): number { return this.#inner.size; }
	get(key: string): V | undefined { return this.#inner.get(this.#key(key)); }
	has(key: string): boolean { return this.#inner.has(this.#key(key)); }
	set(key: string, value: V): this { this.#inner.set(this.#key(key), value); return this; }
	delete(key: string): boolean { return this.#inner.delete(this.#key(key)); }
	clear(): void {
		if (!tenantScoped()) { this.#inner.clear(); return; }
		for (const [key] of [...this.#own()]) this.delete(key);
	}
	forEach(callback: (value: V, key: string, map: Map<string, V>) => void, thisArg?: unknown): void {
		for (const [key, value] of [...this.#own()]) callback.call(thisArg, value, key, this);
	}
	entries(): MapIterator<[string, V]> { return this.#own() as MapIterator<[string, V]>; }
	*keys(): MapIterator<string> { for (const [key] of this.#own()) yield key; }
	*values(): MapIterator<V> { for (const [, value] of this.#own()) yield value; }
	[Symbol.iterator](): MapIterator<[string, V]> { return this.entries(); }
}

/** A Set<string> partitioned by user in hosted mode. */
class ScopedSet implements Set<string> {
	readonly #map = new ScopedMap<true>();
	readonly [Symbol.toStringTag] = "ScopedSet";

	get size(): number { return this.#map.size; }
	add(value: string): this { this.#map.set(value, true); return this; }
	has(value: string): boolean { return this.#map.has(value); }
	delete(value: string): boolean { return this.#map.delete(value); }
	clear(): void { this.#map.clear(); }
	forEach(callback: (value: string, value2: string, set: Set<string>) => void, thisArg?: unknown): void {
		for (const key of [...this.#map.keys()]) callback.call(thisArg, key, key, this);
	}
	*entries(): SetIterator<[string, string]> { for (const key of this.#map.keys()) yield [key, key]; }
	keys(): SetIterator<string> { return this.#map.keys() as SetIterator<string>; }
	values(): SetIterator<string> { return this.#map.keys() as SetIterator<string>; }
	[Symbol.iterator](): SetIterator<string> { return this.values(); }
	// ES2024 set-algebra methods are not used on registries; refuse loudly.
	union(): never { throw new Error("unsupported"); }
	intersection(): never { throw new Error("unsupported"); }
	difference(): never { throw new Error("unsupported"); }
	symmetricDifference(): never { throw new Error("unsupported"); }
	isSubsetOf(): never { throw new Error("unsupported"); }
	isSupersetOf(): never { throw new Error("unsupported"); }
	isDisjointFrom(): never { throw new Error("unsupported"); }
}

/** Entries across ALL users (hosted capacity limits); plain size otherwise. */
export function totalSize(map: Map<string, unknown>): number {
	return map instanceof ScopedMap ? map.totalSize : map.size;
}

/** A registry Map keyed by string ids, per user in hosted mode. */
export function scopedMap<V>(): Map<string, V> {
	return new ScopedMap<V>();
}

/** A registry Set of string ids, per user in hosted mode. */
export function scopedSet(): Set<string> {
	return new ScopedSet();
}
