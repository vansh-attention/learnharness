/**
 * At-rest sealing for hosted mode (STUDY_HOSTED=1): a user's saved keys and
 * subscription tokens are stored as AES-256-GCM ciphertext, keyed from the
 * server secret STUDY_SECRET_KEY. The user id is bound as associated data, so
 * one user's file copied into another user's folder does not open.
 *
 * Local (desktop) mode never calls this: auth.json stays the plain file the
 * app has always hand-edited.
 */
import crypto from "node:crypto";

const VERSION = 1;
const INFO = "study-hosted-sealed-file-v1";

export class SealedFileError extends Error {
	constructor(message = "Sealed record could not be opened") { super(message); this.name = "SealedFileError"; }
}

/** Problems with the server secret (empty = usable). */
export function sealingSecretProblems(env: Record<string, string | undefined> = process.env): string[] {
	const secret = env.STUDY_SECRET_KEY ?? "";
	if (!secret) return ["STUDY_SECRET_KEY is not set"];
	if (secret.length < 32) return ["STUDY_SECRET_KEY must be at least 32 characters"];
	return [];
}

function sealingKey(): Buffer {
	const problems = sealingSecretProblems();
	if (problems.length) throw new SealedFileError(problems[0]);
	return Buffer.from(crypto.hkdfSync("sha256", process.env.STUDY_SECRET_KEY!, Buffer.alloc(0), INFO, 32));
}

interface Envelope { sealed: number; iv: string; tag: string; data: string }

/** Seal `plaintext` for `owner`. Returns the file text (a small JSON envelope). */
export function sealText(plaintext: string, owner: string): string {
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", sealingKey(), iv);
	cipher.setAAD(Buffer.from(owner, "utf8"));
	const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	const envelope: Envelope = { sealed: VERSION, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
	return `${JSON.stringify(envelope)}\n`;
}

/** Is this file text a sealed envelope (as opposed to plain JSON)? */
export function isSealedText(text: string): boolean {
	try {
		const raw = JSON.parse(text) as Partial<Envelope> | null;
		return !!raw && typeof raw === "object" && raw.sealed === VERSION && typeof raw.iv === "string" && typeof raw.tag === "string" && typeof raw.data === "string";
	} catch { return false; }
}

/** Open a sealed envelope for `owner`. Throws SealedFileError on any mismatch. */
export function openSealedText(text: string, owner: string): string {
	if (!isSealedText(text)) throw new SealedFileError();
	const envelope = JSON.parse(text) as Envelope;
	try {
		const decipher = crypto.createDecipheriv("aes-256-gcm", sealingKey(), Buffer.from(envelope.iv, "base64"));
		decipher.setAAD(Buffer.from(owner, "utf8"));
		decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
		return Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
	} catch (error) {
		if (error instanceof SealedFileError) throw error;
		throw new SealedFileError();
	}
}
