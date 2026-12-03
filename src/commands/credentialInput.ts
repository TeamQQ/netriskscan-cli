import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { CliError } from "../output/errors.js";
import { ExitCode } from "../utils/exitCode.js";

export async function promptForKey(): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new CliError(
      "key_input_required",
      "Use an interactive terminal or pipe the API key into config set api-key --stdin.",
      ExitCode.InvalidArgument,
    );
  }
  const muted = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const input = createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
    historySize: 0,
  });
  process.stderr.write("API key: ");
  try {
    return await new Promise<string>((resolve, reject) => {
      const cancel = () =>
        reject(new CliError("key_input_canceled", "API key input canceled.", ExitCode.AuthError));
      input.once("line", resolve);
      input.once("SIGINT", cancel);
      input.once("close", cancel);
      input.once("error", cancel);
    });
  } finally {
    input.close();
    process.stderr.write("\n");
  }
}

export async function chooseRecovery(source?: string): Promise<"google" | "key" | "exit"> {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  const reason = source
    ? `Your saved API key is no longer valid.\nSource: ${source}\n\n`
    : "No API key is configured.\n\n";
  process.stderr.write(
    "\nNetRiskScan Authentication\n\n" +
      reason +
      "Choose how to authenticate.\n\n" +
      "  1. Sign in with Google\n  2. Enter an existing API key\n  3. Exit\n\n",
  );
  try {
    const answer = await new Promise<string>((resolve) => {
      input.once("SIGINT", () => resolve("3"));
      input.once("close", () => resolve("3"));
      input.question("Select an option [1]: ", resolve);
    });
    switch (answer.trim()) {
      case "":
      case "1":
        return "google";
      case "2":
        return "key";
      case "3":
        return "exit";
      default:
        process.stderr.write("Invalid selection. Run the command again and choose 1, 2, or 3.\n");
        return "exit";
    }
  } finally {
    input.close();
  }
}
