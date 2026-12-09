import pg from "pg";

export function createPool(config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool(config);
  pool.on("error", (error) => {
    console.error(
      `Postgres closed an idle pooled connection; the pool discarded it. ${describeConnectionError(error)}`,
    );
  });
  return pool;
}

export function createClient(config: pg.ClientConfig): pg.Client {
  const client = new pg.Client(config);
  client.on("error", (error) => {
    console.error(`Lost a Postgres connection. ${describeConnectionError(error)}`);
  });
  return client;
}

export function describeConnectionError(error: Error): string {
  const code = "code" in error && typeof error.code === "string" ? error.code : "no code";
  return `(${code}) ${error.message}`;
}

export function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return "unknown failure";
  const { cause } = error;
  const described = describeConnectionError(error);
  return cause instanceof Error
    ? `${described}; cause: ${describeConnectionError(cause)}`
    : described;
}
