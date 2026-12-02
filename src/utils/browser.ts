import { spawn } from "node:child_process";

export const WEB_PAGES = {
  keys: "https://www.netriskscan.com/developer/keys",
  plans: "https://www.netriskscan.com/pricing.html",
  billing: "https://www.netriskscan.com/developer/billing",
} as const;

export function isInteractive(machineOutput?: boolean): boolean {
  const ci = process.env.CI?.trim().toLowerCase();
  return Boolean(
    !machineOutput &&
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    (!ci || ci === "false" || ci === "0") &&
    !process.env.GITHUB_ACTIONS &&
    !process.env.TF_BUILD,
  );
}

/** Only accepts known NetRiskScan HTTPS destinations. */
export async function openBrowser(page: keyof typeof WEB_PAGES): Promise<boolean> {
  const url = WEB_PAGES[page];
  const [command, ...args] =
    process.platform === "win32"
      ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.toUpperCase() === "NETRISKSCAN_API_KEY") delete env[name];
  }
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, detached: true, stdio: "ignore", windowsHide: true });
    // Some launchers stay alive until the browser exits. Wait only for immediate launcher errors.
    const timer = setTimeout(() => finish(true), 400);
    function finish(opened: boolean): void {
      clearTimeout(timer);
      child.unref();
      resolve(opened);
    }
    child.once("error", () => finish(false));
    child.once("exit", (code) => finish(code === 0));
  });
}
