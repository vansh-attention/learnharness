/**
 * Hosted mode (STUDY_HOSTED=1): model calls authenticate as the signed-in
 * user, from that user's own saved keys (auth.json under their folder). The
 * server's process.env never holds a provider key in this mode (see
 * assertNoServerProviderKeys) and is never consulted for one.
 *
 * Imported for its side effect before anything calls piModels(): the custom
 * provider module imports it first, and the stores boot imports that.
 */
import { configureModelScope } from "../agent/models.ts";
import { CUSTOM_AUTH_BINDING } from "../core/custom-provider-auth.ts";
import { authStore } from "../store/auth.ts";
import { safeFetch } from "../agent/tools/safe-fetch.ts";
import { currentTenant, HOSTED } from "./tenant.ts";

if (HOSTED) {
	configureModelScope({
		key: () => currentTenant()?.userId,
		env: (name) => (name === CUSTOM_AUTH_BINDING || !currentTenant() ? undefined : authStore.authVars()[name]),
		// The custom endpoint's base URL is user-supplied: public addresses only.
		customFetch: (input, init) => safeFetch(String(input instanceof Request ? input.url : input), init),
	});
}
