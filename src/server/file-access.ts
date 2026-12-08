/** Current optional learner-source preferences, wired by the server
 * composition root into the #157 policy seam. Mandatory #421 protection
 * stays in fs-shared; do NOT add a whole data/userData denial here. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { FileAccessPolicy } from "../agent/tools/file-access.ts";
import { readFileAccessSettings } from "../store/settings.ts";
import { HOSTED } from "./tenant.ts";

/** HOSTED MODE: the signed-in user's uploads/ folder, created on first use.
 *  Throws with no signed-in user (PATHS.uploads fails closed). */
export function hostedSourceHome(): string {
	const uploads = PATHS.uploads;
	fs.mkdirSync(/* turbopackIgnore: true */ uploads, { recursive: true });
	return uploads;
}

export function expandFolder(folder: string, home: string = os.homedir()): string {
	if (folder === "~") return home;
	if (folder.startsWith("~/")) return path.join(home, folder.slice(2));
	if (!path.isAbsolute(folder)) throw new Error("Invalid file-access folder for this server filesystem");
	return path.resolve(folder);
}

/** HOSTED MODE: always restricted to the user's own uploads/ folder; the
 *  user's saved File-access preferences are ignored (they name folders on
 *  the server's disk). */
export function fileAccessPolicy(): FileAccessPolicy {
	if (HOSTED) return { restricted: true, folders: [hostedSourceHome()] };
	const result = readFileAccessSettings();
	if (!result.ok) return { restricted: true, folders: [], error: result.error };
	return { restricted: result.settings.restricted, folders: result.settings.folders.map((folder) => expandFolder(folder)) };
}

/** Safe UI diagnostic, no raw JSON/file contents. A corrupt record must
 * not make the restriction toggle appear safely OFF while reads are blocked. */
export function fileAccessConfigurationError(): string | null {
	const result = readFileAccessSettings();
	return result.ok ? null : result.error;
}
