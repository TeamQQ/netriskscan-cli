## 2.5.0 (unreleased)

- Google sign-in requests access for the interrupted command. A new developer
  can receive a first API key. Existing accounts can resume on short-lived
  access backed by a key on the same account and share its monthly quota.
- Validate and save encrypted credentials before restoring the request. Show
  masked keys and support `config get api-key --show` and `config unset api-key`.
- Use service plan, reset, and upgrade metadata on monthly quota errors and
  include developer registration in missing-key errors.

## [2.4.2](https://github.com/TeamQQ/netriskscan-cli/compare/v2.4.1...v2.4.2) (2026-12-03)


### Bug Fixes

* **auth:** show the authentication menu on first use ([bc0bb60](https://github.com/TeamQQ/netriskscan-cli/commit/bc0bb601b5b1b27b1d5c74b0eebe6337e680af92))

### First-time authentication

- Use the same desktop authentication menu for missing and rejected local credentials.
  First-time users can sign in with Google, enter an existing key, or exit.

## [2.4.1](https://github.com/TeamQQ/netriskscan-cli/compare/v2.4.0...v2.4.1) (2026-12-03)


### Bug Fixes

* **auth:** recover rejected local API keys ([bf4a169](https://github.com/TeamQQ/netriskscan-cli/commit/bf4a169fc6647804d3f769e9f452991faca57ea2))

### Saved credential recovery

- Offer one desktop recovery flow for a rejected saved API key. Verify the
  Google-issued or entered replacement before saving, then retry the interrupted lookup.
- Add `auth login --force` and identify the credential source in errors. Read existing
  local records in place and record the origin of new credentials.

# [2.4.0](https://github.com/TeamQQ/netriskscan-cli/compare/v2.3.2...v2.4.0) (2026-12-02)


### Features

* **auth:** support portable API key configuration and strict precedence ([faffa07](https://github.com/TeamQQ/netriskscan-cli/commit/faffa078feb01403960ebe297061de82afc6d4a2))

## Multi-machine API key configuration

- Resolve credentials in strict order: command argument, environment variable, local credential, then Google sign-in when no credential is configured.
- Add `config set/get/delete api-key`, hidden and stdin input, masked output with `--reveal`, and protected local file storage on Linux and macOS when the native store cannot save.
- Add `--no-login` for unattended lookups. Preserve the original request after a successful first-time Google authorization.
- Keep rejected credentials in place, report authentication and quota errors from the API, and show credential source and verification in `auth status`.

## [2.3.2](https://github.com/TeamQQ/netriskscan-cli/compare/v2.3.1...v2.3.2) (2026-12-02)


### Bug Fixes

* **auth:** keep Google CLI access as the current local credential ([a55f145](https://github.com/TeamQQ/netriskscan-cli/commit/a55f14592b64f6ced00d010c162bb6830c2a8124))
* **auth:** resume CLI queries with temporary Developer API access ([51d12c9](https://github.com/TeamQQ/netriskscan-cli/commit/51d12c92fd22b815c8c40b5112a6951bed058cf7))

## [2.3.1](https://github.com/TeamQQ/netriskscan-cli/compare/v2.3.0...v2.3.1) (2026-12-02)


### Bug Fixes

* **auth:** reuse a saved key before Google recovery ([ae3f0c4](https://github.com/TeamQQ/netriskscan-cli/commit/ae3f0c4c6cdf45e62665995e2708435a4d993d0f))

# [2.3.0](https://github.com/TeamQQ/netriskscan-cli/compare/v2.2.0...v2.3.0) (2026-12-02)


### Features

* **auth:** auto-recover invalid API keys via Google OAuth and resume queries ([85dfddd](https://github.com/TeamQQ/netriskscan-cli/commit/85dfddd2a1a891e611f0f182558789afb66c840a))

# [2.3.0](https://github.com/TeamQQ/netriskscan-cli/compare/v2.2.0...v2.3.0) (2026-12-02)


### Features

* **auth:** add unified authentication state machine and automatic recovery for `invalid_api_key` and revoked/expired keys
* **ux:** display newly issued API key in interactive human mode, clear stale OS credentials before recovery, and deduplicate concurrent recovery in `batch`
* **errors:** separate recoverable credential errors from account restrictions, quota exhaustion, plan/scope errors, and network/5xx failures

# [2.2.0](https://github.com/TeamQQ/netriskscan-cli/compare/v2.1.0...v2.2.0) (2026-12-02)


### Bug Fixes

* **auth:** honor one-time CLI key exchange and reuse saved keys ([b13453a](https://github.com/TeamQQ/netriskscan-cli/commit/b13453abd3081906ff75551033a8440e22d9985e))


### Features

* **cli:** resume queries after loopback Google authorization ([31cf0b5](https://github.com/TeamQQ/netriskscan-cli/commit/31cf0b5f2e58d8a626df8d092e08ca043c4285b3))

# [2.1.0](https://github.com/TeamQQ/netriskscan-cli/compare/v2.0.0...v2.1.0) (2026-12-02)


### Features

* **cli:** complete Google sign-in and resume authenticated queries ([f32bbbb](https://github.com/TeamQQ/netriskscan-cli/commit/f32bbbbb1e23a5e7db664115b1e3ab2eb133c0ac))

## Google authorization

- Start the official Google authorization flow when a terminal query needs a key.
- Save the exchanged key in the OS credential store and resume the original request.
- Add `auth login`, `auth key`, and monthly usage details in `auth status`.

# [2.0.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.6.2...v2.0.0) (2026-12-02)


### Features

* **cli:** require API keys and add credential and quota commands ([f68ca07](https://github.com/TeamQQ/netriskscan-cli/commit/f68ca074e9fe0cdfa180ff51fbf75a4b74f4a4e2))


### BREAKING CHANGES

* **cli:** CLI lookups require a Developer API key. Set NETRISKSCAN_API_KEY in automation or save an existing key in the OS credential store.

## CLI authentication and quota migration

- CLI queries now use authenticated Developer API access and retain success payloads and numeric exit codes.
- Add OS credential storage with `auth save`, `auth show`, `auth status`, and `auth logout`.
- Add `quota` as an alias for `usage`, quota warnings, and actionable quota exhaustion errors.
- Add `upgrade` and `billing` browser entry points. Automatic Google credential delivery and
  Stripe payment verification require backend CLI endpoints.
- Set `NETRISKSCAN_API_KEY` in CI before moving from 1.x to 2.x.

## [1.6.2](https://github.com/TeamQQ/netriskscan-cli/compare/v1.6.1...v1.6.2) (2026-11-28)


### Bug Fixes

* **readme:** route Developer API links to the correct pages ([17cafb8](https://github.com/TeamQQ/netriskscan-cli/commit/17cafb86940729fc2d2d01fb4919cae1ff4d89ff))

## [1.6.1](https://github.com/TeamQQ/netriskscan-cli/compare/v1.6.0...v1.6.1) (2026-11-22)


### Bug Fixes

* link anonymous quota errors to developer registration ([d294e82](https://github.com/TeamQQ/netriskscan-cli/commit/d294e82d60dc7f2c17444ac5a2755bd637dcaf49))

# [1.6.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.5.0...v1.6.0) (2026-11-17)


### Features

* support IP intelligence schema 1.6.0 fields ([#1](https://github.com/TeamQQ/netriskscan-cli/issues/1)) ([7bf9f15](https://github.com/TeamQQ/netriskscan-cli/commit/7bf9f15b4b6c36833d502d09c05543d492c72a4d))

# [1.5.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.4.0...v1.5.0) (2026-09-02)


### Features

* add geolocation and risk reasons to CLI ([7a47c02](https://github.com/TeamQQ/netriskscan-cli/commit/7a47c022c70ca108025edee7c24b9b851cbe8bde))

### Details

- IP geolocation output for `check` (`Location`: country, region, city, time zone), shown
  only for the fields the server actually resolved
- Public risk-reason rendering for `check` (`Risk Reasons`), shown only when the server
  sent any
- SDK typings for `location` and `risk.reasons`: `IpLocation` and `RiskReason`, both
  exported from the package entry point
- Forward-compatible handling of future reason codes, categories and severities - an
  unrecognised value renders instead of throwing or being dropped

### Notes

- `--json` / `--jsonl` remain a passthrough of the API response, so both new fields appear
  there in their raw machine form with no remapping
- A server that predates either field still works unchanged, and neither field affects
  `risk.index`, `--fail-below`, `--fail-on`, or any exit code

# [1.4.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.3.0...v1.4.0) (2026-09-02)


### Features

* **check:** show proxy type and verified search crawler identity ([4386353](https://github.com/TeamQQ/netriskscan-cli/commit/43863534b3d51bb8ce7ba22ac5b0b07fc03c48ee))

# [1.3.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.2.0...v1.3.0) (2026-08-28)


### Features

* **cli:** add anonymous IP check trial ([a02c9df](https://github.com/TeamQQ/netriskscan-cli/commit/a02c9df33fc443cba253d95770f8cb27d6435bdb))

# [1.2.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.1.0...v1.2.0) (2026-08-27)


### Features

* **check:** add Explore footer and API key signup CTA ([dc68f27](https://github.com/TeamQQ/netriskscan-cli/commit/dc68f27b3c3c477e1dc8823a49358348c31869de))

# [1.1.0](https://github.com/TeamQQ/netriskscan-cli/compare/v1.0.0...v1.1.0) (2026-08-27)


### Features

* **check:** show Profile and Service for known infrastructure ([f0e84a2](https://github.com/TeamQQ/netriskscan-cli/commit/f0e84a2953a6f77ac23ee7f677b8b7919a31bb5a))

# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-08-26

### Added

- `netriskscan check <ip>` - query `GET /v1/ip-risk/{ip}`, with human, `--json`,
  `--verbose`, `--fail-below`, and `--fail-on` output modes.
- `netriskscan usage` - query `GET /v1/usage`.
- `netriskscan batch <file>` - client-side batch over `GET /v1/ip-risk/{ip}` with
  controlled concurrency, `--jsonl` output, and `-` for stdin.
- `NetRiskScanClient` SDK (`checkIp`, `getUsage`) with typed responses, automatic
  retry on `429`/`503` honoring `Retry-After`, request timeouts, and `X-Request-Id`
  support.
- Strict tri-state handling for `flags.*` (`true` / `false` / `null`) and for
  `risk.index` (including `0` and `null`).
- Stable CLI exit codes (0-7), documented in the README.
