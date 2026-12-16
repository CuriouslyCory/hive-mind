import { z } from "zod";
export const MAX_SCRATCHPAD_LINK_URL_LENGTH = 512;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

export function isEvidenceUrl(value: string): boolean {
  if (!PRINTABLE_ASCII.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  return url.hostname !== "" && url.username === "" && url.password === "";
}

export const evidenceUrlSchema = z
  .string()
  .min(1)
  .max(MAX_SCRATCHPAD_LINK_URL_LENGTH)
  .refine(
    isEvidenceUrl,
    "Use an http or https URL of printable ASCII (percent-encode the rest), without credentials.",
  );
