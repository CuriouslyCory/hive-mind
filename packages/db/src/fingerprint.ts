import { createHash } from "node:crypto";

export type CanonicalJson =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJson[]
  | { readonly [key: string]: CanonicalJson | undefined };

export const MAX_FINGERPRINT_INPUT_BYTES = 64 * 1024;

export class FingerprintInputTooLargeError extends Error {
  constructor(bytes: number) {
    super(`Fingerprint input is ${bytes} bytes; the limit is ${MAX_FINGERPRINT_INPUT_BYTES}.`);
    this.name = "FingerprintInputTooLargeError";
  }
}

export function canonicalJson(value: CanonicalJson): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${value} has no JSON representation.`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: CanonicalJson) => canonicalJson(item)).join(",")}]`;
  }
  const object = value as { readonly [key: string]: CanonicalJson | undefined };
  const members = Object.keys(object)
    .sort()
    .flatMap((key) => {
      const member = object[key];
      return member === undefined ? [] : [`${JSON.stringify(key)}:${canonicalJson(member)}`];
    });
  return `{${members.join(",")}}`;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function creationFingerprint(input: CanonicalJson): string {
  const canonical = canonicalJson(input);
  const bytes = Buffer.byteLength(canonical, "utf8");
  if (bytes > MAX_FINGERPRINT_INPUT_BYTES) throw new FingerprintInputTooLargeError(bytes);
  return sha256Hex(canonical);
}
