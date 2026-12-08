import { runCli } from "./cli.ts";
import { COMMANDS } from "./commands/index.ts";
import { createInterruptHandler } from "./interrupt.ts";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw error;
  });
}

const interrupt = createInterruptHandler({ exit: (code) => process.exit(code) });
for (const name of ["SIGINT", "SIGTERM"] as const) {
  process.on(name, () => interrupt.handle(name));
}

process.exitCode = await runCli(
  {
    argv: process.argv.slice(2),
    env: process.env,
    cwd: process.cwd(),
    platform: process.platform,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    signal: interrupt.signal,
  },
  COMMANDS,
);
