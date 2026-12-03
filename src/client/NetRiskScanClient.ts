import {
  isMonthlyQuotaError,
  NetRiskScanApiError,
  NetRiskScanConfigError,
  NetRiskScanNetworkError,
} from "./errors.js";
import { generateRequestId, isValidRequestId, parseQuota, parseRateLimit } from "./headers.js";
import { computeBackoffMs, isRetryableFailure, sleep } from "./retry.js";
import type { AnonymousLimitInfo } from "./errors.js";
import type {
  ApiErrorBody,
  ApiResult,
  IpRiskResponse,
  NetRiskScanClientOptions,
  RequestOptions,
  UsageResponse,
} from "./types.js";

export const DEFAULT_BASE_URL = "https://api.netriskscan.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 3;

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function upgradeUrlHeader(headers: Headers): string | undefined {
  const value = headers.get("x-upgrade-url");
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // Older or custom API endpoints may omit the URL or return an invalid header.
  }
}

function quotaResetAt(headers: Headers, seconds?: number): string | undefined {
  const quotaReset = headers.get("x-quota-reset");
  if (quotaReset && /^\d+$/.test(quotaReset)) {
    const reset = new Date(Number(quotaReset) * 1000);
    if (Number.isFinite(reset.getTime())) return reset.toISOString();
  }
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined;
  const responseDate = Date.parse(headers.get("date") ?? "");
  const reset = new Date(
    (Number.isFinite(responseDate) ? responseDate : Date.now()) + seconds * 1000,
  );
  return Number.isFinite(reset.getTime()) ? reset.toISOString() : undefined;
}

async function safeJson(res: Response): Promise<ApiErrorBody | undefined> {
  try {
    return (await res.json()) as ApiErrorBody;
  } catch {
    return undefined;
  }
}

/**
 * Lifts the anonymous-trial fields off an error body, once, here. HTTP bodies are parsed in the
 * client layer only - the output layer receives a typed error, never JSON.
 */
function parseAnonymousLimitInfo(body: ApiErrorBody | undefined): AnonymousLimitInfo | undefined {
  const error = body?.error;
  if (!error) return undefined;
  const { dailyLimit, used, remaining, resetAt, signupUrl } = error;
  if (
    dailyLimit === undefined &&
    used === undefined &&
    remaining === undefined &&
    resetAt === undefined &&
    signupUrl === undefined
  ) {
    return undefined;
  }
  return { dailyLimit, used, remaining, resetAt, signupUrl };
}

/**
 * Client for the NetRiskScan Developer API (`/v1/*` only).
 *
 * Pass an API key for the current Developer API.
 *
 * @example
 * ```ts
 * const client = new NetRiskScanClient({ apiKey: process.env.NETRISKSCAN_API_KEY });
 * ```
 */
export class NetRiskScanClient {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly maxRetries: number;

  constructor(options: NetRiskScanClientOptions = {}) {
    // Optional for direct SDK clients that still connect to older servers.
    this.apiKey = options.apiKey || undefined;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  }

  async checkIp(ip: string, options: RequestOptions = {}): Promise<ApiResult<IpRiskResponse>> {
    return this.request<IpRiskResponse>(`/v1/ip-risk/${encodeURIComponent(ip)}`, options);
  }

  /**
   * Account plan, billing period and quota. Unlike {@link checkIp} this is account data, so it
   * has no anonymous equivalent and requires an API key.
   */
  async getUsage(options: RequestOptions = {}): Promise<ApiResult<UsageResponse>> {
    if (!this.apiKey) {
      throw new NetRiskScanConfigError("An API key is required to query account usage.");
    }
    return this.request<UsageResponse>("/v1/usage", options);
  }

  private redact(value: string): string {
    return this.apiKey ? value.replaceAll(this.apiKey, "[REDACTED]") : value;
  }

  private async request<T>(path: string, options: RequestOptions): Promise<ApiResult<T>> {
    const requestId =
      options.requestId && isValidRequestId(options.requestId)
        ? options.requestId
        : generateRequestId();

    let attempt = 0;

    while (true) {
      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), this.timeout);
      const onExternalAbort = (): void => timeoutController.abort();
      options.signal?.addEventListener("abort", onExternalAbort);

      try {
        const headers: Record<string, string> = {
          Accept: "application/json",
          "X-Request-Id": requestId,
        };
        // Only ever sent when a key actually exists. A `Bearer undefined` would read as a bad key
        // and earn a 401 instead of falling through to the anonymous trial.
        if (this.apiKey) {
          headers.Authorization = `Bearer ${this.apiKey}`;
        }

        const res = await fetch(`${this.baseUrl}${path}`, {
          method: "GET",
          headers,
          redirect: this.apiKey ? "error" : "follow",
          signal: timeoutController.signal,
        });

        const rateLimit = parseRateLimit(res.headers);
        const quota = parseQuota(res.headers);
        const candidate = upgradeUrlHeader(res.headers);
        const upgradeUrl =
          candidate && this.redact(candidate) === candidate ? candidate : undefined;
        const responseRequestId = this.redact(res.headers.get("x-request-id") ?? requestId);

        if (res.ok) {
          const data = (await res.json()) as T;
          return {
            data,
            meta: {
              requestId: responseRequestId,
              rateLimit,
              quota,
              ...(upgradeUrl && { upgradeUrl }),
            },
          };
        }

        const body = await safeJson(res);
        const retryAfterHeader = res.headers.get("retry-after");
        const delay = retryAfterHeader?.trim() ? Number(retryAfterHeader) : NaN;
        const retryAfter = Number.isFinite(delay) && delay >= 0 ? delay : undefined;
        const code = body?.error?.code ?? "unknown_error";
        const plan = res.headers.get("x-developer-plan");

        if (isRetryableFailure(res.status, code) && attempt < this.maxRetries) {
          attempt += 1;
          await sleep(computeBackoffMs(attempt, retryAfter));
          continue;
        }

        throw new NetRiskScanApiError(this.redact(body?.error?.message ?? res.statusText), {
          status: res.status,
          code: this.redact(code),
          apiKeyExpired:
            res.status === 403 &&
            code === "api_key_disabled" &&
            res.headers.get("x-netriskscan-key-expired") === "true",
          requestId: this.redact(body?.error?.requestId ?? responseRequestId),
          retryAfter,
          anonymousUsage: parseAnonymousLimitInfo(body),
          quota: isMonthlyQuotaError(code) ? quota : undefined,
          quotaResetAt: isMonthlyQuotaError(code)
            ? quotaResetAt(res.headers, retryAfter)
            : undefined,
          plan: plan && /^[a-z0-9_-]{1,40}$/i.test(plan) ? this.redact(plan) : undefined,
          upgradeUrl,
        });
      } catch (err) {
        if (err instanceof NetRiskScanApiError) {
          throw err;
        }
        if (isAbortError(err)) {
          if (options.signal?.aborted) {
            throw err;
          }
          throw new NetRiskScanNetworkError(`Request timed out after ${this.timeout}ms`, {
            cause: err,
            requestId,
          });
        }
        throw new NetRiskScanNetworkError(
          err instanceof Error ? this.redact(err.message) : "Network request failed",
          {
            cause: err,
            requestId,
          },
        );
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onExternalAbort);
      }
    }
  }
}
