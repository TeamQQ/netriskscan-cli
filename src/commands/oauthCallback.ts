import { createServer, type ServerResponse } from "node:http";
import { CliError } from "../output/errors.js";
import { ExitCode } from "../utils/exitCode.js";

export const OAUTH_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CALLBACK_PATH = "/oauth/callback";
const LOOPBACK_HOST = "127.0.0.1";

export async function listenForAuthorization(state: string) {
  let complete!: (result: { code: string } | { error: string }) => void;
  const result = new Promise<{ code: string } | { error: string }>((resolve) => {
    complete = resolve;
  });
  let accepted = false;
  let browserResponse: ServerResponse | undefined;
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.setHeader("Connection", "close");
    if (request.method !== "GET" || request.headers.host !== origin.host) {
      response.writeHead(400).end("Invalid callback.");
      return;
    }
    const url = request.url ?? "";
    const separator = url.indexOf("?");
    const path = separator < 0 ? url : url.slice(0, separator);
    if (path !== CALLBACK_PATH) {
      response.writeHead(404).end("Page not found.");
      return;
    }
    const params = new URLSearchParams(separator < 0 ? "" : url.slice(separator + 1));
    const states = params.getAll("state");
    const codes = params.getAll("code");
    const errors = params.getAll("error");
    const code =
      codes.length === 1 && !errors.length && OAUTH_TOKEN.test(codes[0]) ? codes[0] : null;
    const failure = errors.length === 1 && !codes.length && errors[0] ? errors[0] : null;
    if (accepted || states.length !== 1 || states[0] !== state || (!code && !failure)) {
      response.writeHead(400).end("Invalid or completed callback.");
      return;
    }
    accepted = true;
    const finish = () => {
      if (code) complete({ code });
      else if (failure) complete({ error: failure });
    };
    response.once("close", finish);
    if (code) {
      browserResponse = response;
      complete({ code });
    } else if (failure) {
      response.writeHead(400).end("Google sign-in did not complete. Return to NetRiskScan CLI.");
      complete({ error: failure });
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", () =>
      reject(
        new CliError(
          "callback_unavailable",
          "Could not start the local Google sign-in callback.",
          ExitCode.AuthError,
        ),
      ),
    );
    server.listen(0, LOOPBACK_HOST, () => {
      const address = server.address();
      if (address && typeof address !== "string") resolve(address.port);
    });
  });
  const origin = new URL(`http://${LOOPBACK_HOST}:${port}`);

  return {
    redirectUri: new URL(CALLBACK_PATH, origin).href,
    async wait(deadline: number, signal: AbortSignal): Promise<string> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancel: (() => void) | undefined;
      try {
        signal.throwIfAborted();
        const timeout = new Promise<never>((_, reject) => {
          cancel = () => reject(signal.reason);
          signal.addEventListener("abort", cancel, { once: true });
          timer = setTimeout(
            () =>
              reject(
                new CliError(
                  "transaction_expired",
                  "Google authorization expired before the browser returned. Run the command again.",
                  ExitCode.AuthError,
                ),
              ),
            Math.max(0, deadline - Date.now()),
          );
        });
        const callback = await Promise.race([result, timeout]);
        signal.throwIfAborted();
        if ("code" in callback) return callback.code;
        if (callback.error === "access_denied") {
          throw new CliError(
            "authorization_canceled",
            "Google authorization was canceled.",
            ExitCode.AuthError,
          );
        }
        if (callback.error === "temporarily_unavailable") {
          throw new CliError(
            "oauth_failed",
            "Google sign-in is temporarily unavailable. Try again later.",
            ExitCode.AuthError,
          );
        }
        throw new CliError(
          "oauth_failed",
          "Google sign-in failed in the browser. Run the command again.",
          ExitCode.AuthError,
        );
      } finally {
        clearTimeout(timer);
        if (cancel) signal.removeEventListener("abort", cancel);
      }
    },
    finish(success: boolean, temporary = false) {
      if (!browserResponse || browserResponse.writableEnded) return;
      if (success) {
        browserResponse.writeHead(200).end(
          "NetRiskScan CLI Authorization Successful\n\n" +
          (temporary
            ? "Your account has been authenticated and the CLI has temporary Developer API access.\n\n"
            : "Your account has been authenticated and the CLI has an API key.\n\n") +
          "You can close this window and return to your terminal.\n",
        );
      } else {
        browserResponse.writeHead(400).end("NetRiskScan CLI could not finish authorization. Return to your terminal.");
      }
    },
    close() {
      server.close();
      if (!browserResponse || browserResponse.writableEnded) server.closeIdleConnections();
      else server.closeAllConnections();
    },
  };
}
