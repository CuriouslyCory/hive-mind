import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { CommandContext } from "../command.ts";
import { eventNames, harnesses } from "./harness.ts";

const codex = harnesses.codex;

const response = z.object({
  id: z.literal(2),
  result: z.object({
    data: z.array(
      z.object({
        hooks: z.array(
          z.object({
            eventName: z.string(),
            command: z.string().nullish(),
            enabled: z.boolean(),
            trustStatus: z.string(),
          }),
        ),
      }),
    ),
  }),
});

function state(message: unknown) {
  const hooks = response
    .parse(message)
    .result.data.flatMap((item) => item.hooks)
    .filter((item) => item.command === codex.command);
  if (hooks.some((item) => !item.enabled)) return "disabled";
  if (hooks.some((item) => item.trustStatus !== "trusted" && item.trustStatus !== "managed"))
    return "review-required";
  if (hooks.length > eventNames(codex).length) return "duplicate";
  return eventNames(codex).every((name) =>
    hooks.some((item) => item.eventName.toLowerCase() === name.toLowerCase()),
  )
    ? "enabled"
    : "missing";
}

export async function inspectCodex(context: CommandContext, dir: string) {
  return new Promise<string>((resolve) => {
    const child = spawn("codex", ["app-server", "--stdio"], {
      cwd: dir,
      env: context.env,
      stdio: ["pipe", "pipe", "ignore"],
      signal: context.signal,
    });
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => finish("unknown"), 3000);
    let finished = false;
    function finish(status: string) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (child.pid && child.exitCode === null) child.kill();
      resolve(status);
    }
    child.on("error", () => finish("unknown"));
    child.stdin.on("error", () => finish("unknown"));
    child.once("close", () => finish("unknown"));
    function send(id: number, method: string, params: unknown) {
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    }
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message.id === 1) send(2, "hooks/list", { cwds: [dir] });
        if (message.id === 2) finish(state(message));
      } catch {
        finish("unknown");
      }
    });
    send(1, "initialize", { clientInfo: { name: "hivemind", version: "1" } });
  }).catch(() => "unknown");
}
