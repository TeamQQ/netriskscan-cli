import type { KnownErrorCode } from "../client/errors.js";

export const ExitCode = {
  Success: 0,
  GeneralError: 1,
  InvalidArgument: 2,
  AuthError: 3,
  ApiError: 4,
  RateLimitOrQuota: 5,
  CiPolicyFailed: 6,
  AssessmentUnavailable: 7,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export function exitCodeForApiErrorCode(code: string): ExitCodeValue {
  switch (code as KnownErrorCode) {
    case "invalid_api_key":
    case "api_key_invalid":
    case "api_key_required":
    case "api_key_expired":
    case "api_key_revoked":
    case "api_key_disabled":
    case "account_not_active":
    case "account_deleted":
    case "account_disabled":
    case "account_suspended":
    case "account_restricted":
    case "scope_not_allowed":
    case "plan_not_allowed":
    case "subscription_required":
      return ExitCode.AuthError;
    // The anonymous daily trial is an allowance like any other, so it reuses code 5 rather than
    // adding an eighth exit code that every script would have to learn.
    case "rate_limit_exceeded":
    case "quota_exceeded":
    case "quota_exhausted":
    case "monthly_quota_exceeded":
    case "anonymous_daily_limit_reached":
      return ExitCode.RateLimitOrQuota;
    default:
      if (
        code === "authorization_canceled" ||
        code === "transaction_expired" ||
        code === "oauth_failed" ||
        code === "credential_store_unavailable"
      ) {
        return ExitCode.AuthError;
      }
      return ExitCode.ApiError;
  }
}
