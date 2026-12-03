import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export const WEB_PAGES = {
  register: "https://www.netriskscan.com/developer/register",
  keys: "https://www.netriskscan.com/developer/keys",
  plans: "https://www.netriskscan.com/pricing.html",
  billing: "https://www.netriskscan.com/developer/billing",
} as const;
export const LOOPBACK_AUTHORIZATION_PAGE = "https://www.netriskscan.com/developer/cli/loopback";

export function isInteractive(machineOutput?: boolean): boolean {
  const ci = process.env.CI?.trim().toLowerCase();
  return Boolean(
    !machineOutput &&
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    process.stderr.isTTY &&
    (!ci || ci === "false" || ci === "0") &&
    !process.env.GITHUB_ACTIONS &&
    !process.env.TF_BUILD,
  );
}

export function canAuthorizeInBrowser(): boolean {
  if (!isInteractive()) return false;
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false;
  if (
    process.platform === "linux" &&
    (existsSync("/.dockerenv") || existsSync("/run/.containerenv"))
  )
    return false;
  return (
    process.platform !== "linux" || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
  );
}

export async function openBrowser(page: keyof typeof WEB_PAGES): Promise<boolean> {
  return launch(WEB_PAGES[page]);
}

export async function openAuthorizationBrowser(url: string): Promise<boolean> {
  const destination = new URL(url);
  if (destination.href.split("#", 1)[0] !== LOOPBACK_AUTHORIZATION_PAGE) return false;
  return launch(destination.href);
}

/** Launch without a shell, including when a transaction URL contains ampersands. */
async function launch(url: string): Promise<boolean> {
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
