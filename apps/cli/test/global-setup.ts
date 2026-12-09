import { build } from "../scripts/build.ts";
import { PROBE_BINARY, SHELL_BINARY } from "./helpers/binaries.ts";

export default function setup(): void {
  build({ entry: "test/native/probe.ts", outfile: PROBE_BINARY, commit: "test" });
  build({ entry: "test/fixtures/shell-entry.ts", outfile: SHELL_BINARY, commit: "test" });
}
