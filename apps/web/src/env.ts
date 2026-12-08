import { z } from "zod";

const vercelHost = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

export const envSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url().optional(),

  DATABASE_URL: z.url(),
  DATABASE_URL_UNPOOLED: z.url().optional(),

  GITHUB_CLIENT_ID: z.string().min(1),
  GITHUB_CLIENT_SECRET: z.string().min(1),
  OAUTH_PROXY_SECRET: z.string().min(32),

  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),
  VERCEL_PROJECT_PRODUCTION_URL: vercelHost,
  VERCEL_URL: vercelHost,
  VERCEL_BRANCH_URL: vercelHost,
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

const cronSecretSchema = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .string()
    .regex(/^[\x21-\x7e]{16,}$/, "Must be at least 16 printable ASCII characters without spaces.")
    .optional(),
);

export function readCronSecret(
  source: Record<string, string | undefined> = process.env,
): string | undefined {
  const result = cronSecretSchema.safeParse(source.CRON_SECRET);
  if (result.success) return result.data;
  console.error(`Invalid CRON_SECRET:\n${z.prettifyError(result.error)}`);
  return undefined;
}

let parsed: Env | undefined;

function load(): Env {
  parsed ??= parseEnv(process.env);
  return parsed;
}

export const env: Readonly<Env> = new Proxy({} as Env, {
  get: (_target, key) => Reflect.get(load(), key),
  has: (_target, key) => Reflect.has(load(), key),
  ownKeys: () => Reflect.ownKeys(load()),
  getOwnPropertyDescriptor: (_target, key) => Reflect.getOwnPropertyDescriptor(load(), key),
});
