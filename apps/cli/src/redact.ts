const REDACTED = "[REDACTED]";

const MIN_SECRET_LENGTH = 8;

const secrets = new Set<string>();

export function registerSecret(secret: string): void {
  if (secret.length >= MIN_SECRET_LENGTH) secrets.add(secret);
}

export function clearRegisteredSecrets(): void {
  secrets.clear();
}

const SHAPES: readonly [RegExp, string][] = [
  [/(authorization["']?\s*[:=]\s*)(["']?)[^\s"',;]+(?:\s+[^\s"',;]+)?/gi, `$1$2${REDACTED}`],
  [/\b(bearer\s+)[^\s"',;]+/gi, `$1${REDACTED}`],
];

export function redact(text: string): string {
  let result = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    result = result.replaceAll(secret, REDACTED);
  }
  for (const [pattern, replacement] of SHAPES) result = result.replace(pattern, replacement);
  return result;
}
