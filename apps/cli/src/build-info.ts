declare const HIVEMIND_BUILD_VERSION: string;
declare const HIVEMIND_BUILD_COMMIT: string;
declare const HIVEMIND_BUILD_TARGET: string;
declare const HIVEMIND_DEFAULT_ORIGIN: string;

export const PRODUCTION_ORIGIN = "https://hivemind.curiouslycory.com";

export const BUILD_VERSION: string =
  typeof HIVEMIND_BUILD_VERSION === "string" ? HIVEMIND_BUILD_VERSION : "0.0.0-dev";

export const BUILD_COMMIT: string =
  typeof HIVEMIND_BUILD_COMMIT === "string" ? HIVEMIND_BUILD_COMMIT : "unknown";

export const BUILD_TARGET: string =
  typeof HIVEMIND_BUILD_TARGET === "string" ? HIVEMIND_BUILD_TARGET : "node";

export const DEFAULT_ORIGIN: string =
  typeof HIVEMIND_DEFAULT_ORIGIN === "string" ? HIVEMIND_DEFAULT_ORIGIN : PRODUCTION_ORIGIN;
