const [command, ...rest] = process.argv.slice(2);

if (command === "args") {
  process.stdout.write(`${JSON.stringify(rest)}\n`);
} else if (command === "exit") {
  process.exitCode = Number(rest[0]);
} else if (command === "trap" || command === "wait") {
  if (command === "trap") {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, () => {
        process.stdout.write(`got ${signal}\n`);
        process.exit(7);
      });
    }
  }
  setInterval(() => {}, 1000);
  process.stdout.write("ready\n");
} else {
  process.stderr.write(`fixture: unknown command ${command}\n`);
  process.exitCode = 64;
}
