import type { QuotaInfo } from "./types.js";

export const KNOWN_ERROR_CODES = [
  "invalid_ip",
  "invalid_request",
  "unsupported_parameter",
  "invalid_api_key",
  "api_key_invalid",
  "api_key_required",
  "api_key_expired",
  "api_key_revoked",
  "api_key_disabled",
  "account_not_active",
  "account_deleted",
  "account_disabled",
  "account_suspended",
  "account_restricted",
  "subscription_required",
  "plan_not_allowed",
  "scope_not_allowed",
  "not_found",
  "feature_not_available",
  "rate_limit_exceeded",
  "quota_exceeded",
  "quota_exhausted",
  "monthly_quota_exceeded",
  "anonymous_daily_limit_reached",
  "temporarily_unavailable",
] as const;

export type KnownErrorCode = (typeof KNOWN_ERROR_CODES)[number];

/**
 * The anonymous trial's daily allowance is spent. Deterministic until the UTC reset, so unlike
 * `rate_limit_exceeded` it is never retried - see `isRetryableFailure`.
 */
export const ANONYMOUS_DAILY_LIMIT_CODE = "anonymous_daily_limit_reached";

export function isMonthlyQuotaError(code?: string): boolean {
  return (
    code === "quota_exceeded" || code === "monthly_quota_exceeded" || code === "quota_exhausted"
  );
}

const RECOVERABLE_AUTH_ERROR_CODES = new Set<string>([
  "api_key_required",
  "invalid_api_key",
  "api_key_invalid",
  "api_key_expired",
  "api_key_revoked",
]);

const ACCOUNT_RESTRICTED_ERROR_CODES = new Set<string>([
  "api_key_disabled",
  "account_not_active",
  "account_deleted",
  "account_disabled",
  "account_suspended",
  "account_restricted",
]);

/**
 * Returns true when an API error indicates a missing, invalid, expired, or revoked credential
 * reported by the Developer API.
 * Never matches quota, plan/scope, account-restriction, or 5xx/network errors.
 */
export function isRecoverableAuthError(status: number, code?: string): boolean {
  return (
    (status === 401 || status === 403) &&
    code !== undefined &&
    RECOVERABLE_AUTH_ERROR_CODES.has(code)
  );
}

/** Returns true when the account or key is disabled/frozen/restricted and cannot be recovered by re-login. */
export function isAccountRestrictedError(code?: string): boolean {
  return code !== undefined && ACCOUNT_RESTRICTED_ERROR_CODES.has(code);
}

export function isRejectedCredential(error: unknown): boolean {
  return (
    error instanceof NetRiskScanApiError &&
    (error.status === 401 || error.status === 403) &&
    ((error.code !== "api_key_required" && isRecoverableAuthError(error.status, error.code)) ||
      error.code === "account_deleted" ||
      (error.status === 403 && error.code === "api_key_disabled" && error.apiKeyExpired === true))
  );
}

/**
 * Anonymous-trial allowance carried on a `429 anonymous_daily_limit_reached`.
 *
 * Parsed once in the client layer so the output layer never has to touch an HTTP body. Every
 * field is optional: a server that only sends `code` and `message` must still work.
 */
export interface AnonymousLimitInfo {
  dailyLimit?: number;
  used?: number;
  remaining?: number;
  resetAt?: string;
  signupUrl?: string;
}

export class NetRiskScanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetRiskScanError";
  }
}

/** Thrown for client-side configuration problems, e.g. a missing API key. */
export class NetRiskScanConfigError extends NetRiskScanError {
  constructor(message: string) {
    super(message);
    this.name = "NetRiskScanConfigError";
  }
}

export interface NetRiskScanApiErrorOptions {
  status: number;
  code: string;
  apiKeyExpired?: boolean;
  requestId?: string;
  retryAfter?: number;
  anonymousUsage?: AnonymousLimitInfo;
  quota?: QuotaInfo;
  quotaResetAt?: string;
  plan?: string;
  upgradeUrl?: string;
}

/** Thrown when the Developer API responds with a non-2xx status. */
export class NetRiskScanApiError extends NetRiskScanError {
  readonly status: number;
  readonly code: string;
  readonly apiKeyExpired?: boolean;
  readonly requestId?: string;
  readonly retryAfter?: number;
  /** Present when the server reported anonymous-trial allowance alongside the error. */
  readonly anonymousUsage?: AnonymousLimitInfo;
  readonly quota?: QuotaInfo;
  readonly quotaResetAt?: string;
  readonly plan?: string;
  readonly upgradeUrl?: string;

  constructor(message: string, options: NetRiskScanApiErrorOptions) {
    super(message);
    this.name = "NetRiskScanApiError";
    this.status = options.status;
    this.code = options.code;
    if (options.apiKeyExpired) this.apiKeyExpired = true;
    this.requestId = options.requestId;
    this.retryAfter = options.retryAfter;
    this.anonymousUsage = options.anonymousUsage;
    this.quota = options.quota;
    this.quotaResetAt = options.quotaResetAt;
    this.plan = options.plan;
    this.upgradeUrl = options.upgradeUrl;
  }
}

export interface NetRiskScanNetworkErrorOptions {
  cause?: unknown;
  requestId?: string;
}

/** Thrown for transport-level failures: timeouts, DNS errors, connection resets, etc. */
export class NetRiskScanNetworkError extends NetRiskScanError {
  override readonly cause?: unknown;
  readonly requestId?: string;

  constructor(message: string, options: NetRiskScanNetworkErrorOptions = {}) {
    super(message);
    this.name = "NetRiskScanNetworkError";
    this.cause = options.cause;
    this.requestId = options.requestId;
  }
}
