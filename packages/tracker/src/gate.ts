const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

export function trackerPageEnabled(
  nodeEnv: string | undefined,
  host: string | null | undefined,
  vercelEnv: string | undefined,
): boolean {
  return (
    nodeEnv === "development" &&
    (vercelEnv === undefined || vercelEnv === "development") &&
    typeof host === "string" &&
    LOCAL_HOST.test(host)
  );
}

export function trackerCliAllowed(vercelEnv: string | undefined): boolean {
  return vercelEnv !== "production" && vercelEnv !== "preview";
}
