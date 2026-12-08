import { spawn } from "node:child_process";

export function openBrowser(url: string, platform: NodeJS.Platform): Promise<boolean> {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return Promise.resolve(false);
  }
  const opener = platform === "darwin" ? "open" : platform === "linux" ? "xdg-open" : null;
  if (!opener) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      const child = spawn(opener, [parsed.href], { stdio: "ignore", detached: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
