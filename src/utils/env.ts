export function resolveBaseUrl(cliValue?: string): string | undefined {
  return cliValue ?? process.env.NETRISKSCAN_BASE_URL;
}
