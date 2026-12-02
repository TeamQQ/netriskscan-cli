# NetRiskScan CLI

**IP intelligence for products, infrastructure, and security automation.**

`netriskscan-cli` is the official command-line interface and typed TypeScript client for the [NetRiskScan Developer API](https://www.netriskscan.com/developer/docs). It helps engineering teams inspect IP addresses, enrich network context, evaluate reputation signals, and bring IP intelligence into existing applications and automated workflows.

Use the CLI for investigations and operational tasks. Use the TypeScript client or Developer API to integrate the same server-side assessment into your own product.

[![CI](https://github.com/TeamQQ/netriskscan-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/TeamQQ/netriskscan-cli/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/netriskscan-cli.svg)](https://www.npmjs.com/package/netriskscan-cli)
[![Website](https://img.shields.io/badge/website-netriskscan.com-informational)](https://www.netriskscan.com)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<p align="center">
  <a href="https://www.netriskscan.com/pricing.html"><strong>Developer API &amp; plans</strong></a>
  &nbsp;·&nbsp;
  <a href="https://www.npmjs.com/package/netriskscan-cli">npm package</a>
  &nbsp;·&nbsp;
  <a href="https://www.netriskscan.com/methodology.html">Scoring methodology</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/TeamQQ/netriskscan-cli/issues">Support</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/TeamQQ/netriskscan-cli/main/assets/netriskscan-cli-social-preview.png" alt="NetRiskScan CLI — IP Risk Intelligence for Developers" width="760" />
</p>

## Quick start

**Developer API requires a valid API Key.**

```bash
npx netriskscan-cli check 8.8.8.8
```

With a valid configured key, the lookup runs immediately. When an interactive
command's environment key is rejected, the CLI tries the key saved in the OS
credential store. If no local key works and automatic Google sign-in is available,
the CLI opens your browser. After sign-in returns to the CLI on `127.0.0.1`, the
CLI resumes the query with temporary access if the account has an active key
that allows the operation.

The loopback endpoint requires the current NetRiskScan service. With an existing key
you can continue using the CLI on a headless device or against an older deployment.

## Product overview

NetRiskScan turns an IP address into structured network intelligence through one Developer API. The CLI is the fastest way to evaluate the service from a terminal; the bundled TypeScript client provides a direct integration path for Node.js applications.

The CLI does not calculate a separate score or invent classifications locally. Risk assessment, signal evaluation, and enrichment are performed by the NetRiskScan API. The client presents the server response in human-readable or machine-readable form.

**Important score semantics:** the NetRiskScan Index is a cleanliness-oriented score. A higher Index means a cleaner address; it is not a threat score.

## Use cases

NetRiskScan can provide IP intelligence as an input to existing product and security workflows:

- **Account and transaction risk workflows** — enrich signup, login, checkout, and account-review events with proxy, VPN, Tor, datacenter, scanner, and abuse signals.
- **Traffic classification** — distinguish network and anonymity characteristics when evaluating incoming connections.
- **Infrastructure validation** — review VPS, hosting, and IP-pool reputation before deployment, migration, or provider changes.
- **Security operations** — add network attribution and server-returned risk reasons to incident triage, support investigations, and log analysis.
- **Automation and CI/CD** — screen IP lists, consume JSON/JSONL output, and apply explicit policy gates with stable exit codes.

NetRiskScan provides diagnostic network intelligence, not a complete fraud engine or an automatic verdict. Combine its signals with your own application context and decision policies.

## Intelligence returned

The Developer API provides a normalized assessment and supporting network context:

| Data                         | What it provides                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **NetRiskScan Index & band** | A normalized IP cleanliness assessment. Higher is cleaner.                                                                               |
| **Independent signals**      | Proxy, VPN, Tor, datacenter, scanner, and abuse flags. Each signal preserves `true`, `false`, or `null` (unknown).                       |
| **Network attribution**      | Network type, profile, service, ASN, organization, operator domain, and containing CIDR range when resolved.                             |
| **IP geolocation**           | Network-level country, region, city, continent, postal code, approximate coordinates, and time zone when available.                      |
| **Verified identity**        | Known search-crawler identity, such as Googlebot, Bingbot, or Applebot, when verified by the API.                                        |
| **Risk reasons**             | Server-generated reason codes with category and severity. Reasons can describe positive infrastructure evidence as well as risk signals. |

Fields are returned only when the API can resolve them. Unknown or unavailable values are not silently converted into negative signals.

## Installation

Requires **Node.js 20 or later**.

Run on demand with `npx`:

```bash
npx netriskscan-cli check 1.1.1.1
```

Or install globally:

```bash
npm install -g netriskscan-cli
netriskscan check 1.1.1.1
```

The installed executable is `netriskscan`; the npm package name is `netriskscan-cli`.

## Access model

The CLI resolves credentials in this order: `--api-key`, `NETRISKSCAN_API_KEY`,
then the OS credential store. CLI lookups send `Authorization: Bearer <API_KEY>`.
A rejected key returns an authentication error. The Free plan and paid plans use
account-level quota.

### Migrating from 1.x

Version 2 requires a key for all CLI lookups. Set `NETRISKSCAN_API_KEY` in CI/CD.
Interactive Google sign-in can save temporary access locally. Existing authenticated scripts use
the same query commands, success payloads, and numeric exit codes. Read `error.code`
to distinguish failures that share an exit code.

## Getting an API key

To use an eligible key already on your account, sign in before running a query:

```bash
npx netriskscan-cli auth login
```

If the system browser cannot open, the CLI prints an authorization link. Open it in
a browser on the same computer and keep the terminal running. The terminal waits
up to ten minutes. Press Ctrl+C to cancel the query.

Interactive `check --json` and `batch --jsonl` keep the response on stdout and put
sign-in messages on stderr. Set `NETRISKSCAN_API_KEY` for CI, redirected output, or
batch input piped on stdin.

If your account has no eligible key, create one in the Developer Console.
For a key you already manage in the [Developer Console](https://www.netriskscan.com/developer/keys),
use `ip-risk:read` for `check` and `batch` and `usage:read` for quota and plan
reads. Load the key from your secret manager into `NETRISKSCAN_API_KEY`.

```bash
npx netriskscan-cli auth save
npx netriskscan-cli check 8.8.8.8
```

You can also pipe a key from a secret manager into `npx netriskscan-cli auth save --stdin`.
The CLI saves it in Windows Credential Manager, macOS Keychain, or Linux Secret Service.
If the store is unavailable, supply `NETRISKSCAN_API_KEY` from your secret manager for
each invocation. `auth save` sets the variable within its own process.

| Command                           | What it does                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| `npx netriskscan-cli auth key`    | Reveals the stored key in an interactive terminal. `auth show` is also supported.           |
| `npx netriskscan-cli auth status` | Checks the selected credential and shows available plan and monthly usage information.     |
| `npx netriskscan-cli auth logout` | Removes the local credential. Server-side revocation is available in the Developer Console. |

Google sign-in saves temporary Developer API access as the current local
credential in the OS credential store. The token is never displayed. Explicit
`--api-key` and `NETRISKSCAN_API_KEY` still take precedence. Use `auth save` to
set a long-lived Key as the local credential.

### Automatic authentication recovery

When an interactive command (`check`, `usage`, `quota`, or `batch`) receives a
recoverable authentication error (`invalid_api_key`, `api_key_invalid`,
`api_key_required`, `api_key_expired`, or `api_key_revoked`) for a stored key or
`NETRISKSCAN_API_KEY`:

- If the environment key is rejected, the CLI tries the key in the OS credential
  store. If it works, the command continues without opening Google sign-in.
- If neither key works, the CLI clears any rejected CLI-managed key and opens
  Google sign-in once. The server randomly selects an eligible key on that account
  and grants access for up to 15 minutes. The CLI saves the token in the OS
  credential store when available and retries the original request with its flags,
  arguments, and output format. Subsequent commands can use the same credential
  until it expires or the server rejects it.
- If the environment key is stale, unset or update `NETRISKSCAN_API_KEY` to skip
  the failed attempt on later commands.
- Explicit `--api-key`, non-interactive/CI terminals, quota exhaustion, network
  errors, and 5xx errors never trigger automatic browser sign-in. If a saved
  temporary credential is disabled or lacks a scope needed by another command,
  an interactive command can start a new authorization for that operation.

The loopback flow uses a random state, PKCE S256, and RSA-encrypted key delivery.
The OS credential store holds the key and any pending delivery proof. If an
account has an active key but this computer lacks a copy, use `netriskscan auth save`
with a copy of a valid key. The server stores a one-way hash and cannot download
the original key again.

## CLI and TypeScript integration

Use the command-line interface for manual checks, operational scripts, batch screening, and CI/CD. For Node.js or TypeScript applications, the same npm package exports `NetRiskScanClient` and typed response/error definitions.

Install it as an application dependency:

```bash
npm install netriskscan-cli
```

Minimal integration:

```ts
import { NetRiskScanClient } from "netriskscan-cli";

const client = new NetRiskScanClient({
  apiKey: process.env.NETRISKSCAN_API_KEY,
});

const { data } = await client.checkIp("1.1.1.1");

console.log("NetRiskScan Index:", data.risk.index);
console.log("Proxy:", data.flags.proxy);
console.log("VPN:", data.flags.vpn);
console.log("Network:", data.network.organization);
```

The SDK preserves the API's response semantics, including nullable signals and optional enrichment fields. It does not reproduce the scoring model locally.

## Table of contents

- [Quick start](#quick-start)
- [Product overview](#product-overview)
- [Use cases](#use-cases)
- [Intelligence returned](#intelligence-returned)
- [Installation](#installation)
- [Access model](#access-model)
- [Getting an API key](#getting-an-api-key)
- [CLI and TypeScript integration](#cli-and-typescript-integration)
- [IP risk check](#ip-risk-check)
- [Usage & quota](#usage--quota)
- [Upgrade & billing](#upgrade--billing)
- [Batch processing](#batch-processing)
- [JSON output](#json-output)
- [JSONL output](#jsonl-output)
- [CI/CD](#cicd)
- [Environment variables](#environment-variables)
- [Exit codes](#exit-codes)
- [API errors](#api-errors)
- [Rate limits & quota](#rate-limits--quota)
- [SDK usage](#sdk-usage)
- [Security](#security)
- [Developer API](#developer-api)
- [FAQ](#faq)
- [Official resources](#official-resources)
- [Contributing](#contributing)
- [License](#license)

## IP risk check

```bash
netriskscan check <ip> [options]
```

Calls GET /v1/ip-risk/{ip} with a Developer API key that has the ip-risk:read scope.

Supports **IP Intelligence Schema 1.6.0**: `network.domain` / `network.range` and the
extended `location` fields (continent, postal code, approximate coordinates). The
upgrade is purely additive - a server that predates these fields still works unchanged,
and `--json` / `--jsonl` pass every field through verbatim.

```bash
$ netriskscan check 1.1.1.1

NetRiskScan

IP                1.1.1.1
Index             92
Band              excellent
Assessment        complete

Risk Reasons
Public Infrastructure         info

Network
Type              public_infrastructure
Connection        direct
ASN               AS13335
Organization      Cloudflare, Inc.
Domain            cloudflare.com
Network Range     1.1.1.0/24

Location
Country           United States (US)
Continent         North America (NA)
Time Zone         America/Los_Angeles

Signals
Proxy             No
Proxy Type        -
VPN               No
Tor               No
Datacenter        Unknown
Scanner           No
Abuse             No

Identity
Search Crawler    No
Crawler           -

Request ID        req_xxxxxxxx
```

Output above is illustrative of the format - actual values always come from the live
API response.

### Proxy, VPN and Tor Signals

`netriskscan check` doubles as a proxy detection CLI, VPN detection CLI and Tor
detection CLI in one command: the `Signals` block reports `Proxy`, `VPN`, `Tor`,
`Datacenter`, `Scanner` and `Abuse` as independent three-state flags
(`true` / `false` / `unknown`), so it also works as a datacenter IP checker without
collapsing an unresolved signal into a false negative.

### Proxy Type

`Proxy Type` is a classification detail for an address already detected as a proxy - it
refines `Proxy`, it does not replace it. It renders as `-`, not `Unknown`, whenever the
address is not a proxy at all:

```text
Signals
Proxy             Yes
Proxy Type        Residential Proxy
```

The server-reported machine value (`residential_proxy`, `isp_proxy`, `mobile_proxy`,
`datacenter_proxy`, `unknown_proxy`) is what `--json`/`--jsonl` carry; the CLI only maps
it to a human-readable label (`Residential Proxy`, `ISP Proxy`, ...) in the default
terminal output.

### Search Crawler

The `Identity` block shows whether the NetRiskScan API has verified this address as a
known search engine crawler, and if so, its canonical name (`Googlebot`, `Bingbot`,
`Applebot`, ...) exactly as the server sends it - the CLI never reformats, cases, or
enumerates crawler names locally. **The CLI does not perform crawler verification
itself; it only displays the classification the API already returned.** A verified
crawler is identity information, not a risk signal, so it never affects `risk.index`,
`--fail-on`, or the CLI's exit code.

### Network Domain and Range

Schema 1.6.0 adds two network-attribution rows, shown only when the server resolved
them:

```text
Network
Type              public_infrastructure
Connection        direct
ASN               AS15169
Organization      Google LLC
Domain            google.com
Network Range     8.8.8.0/24
```

- `Domain` is the **operating organisation's trusted primary domain** (e.g.
  `google.com`, `cloudflare.com`) - the operator itself, not a website hosted on the
  address and not a cloud customer's domain. The CLI never infers it from the ASN,
  organization or reverse DNS; it prints only what the server sent.
- `Network Range` is the **canonical CIDR prefix containing the queried address** (IPv4
  or IPv6, e.g. `8.8.8.0/24` or `2001:4860:4840::/42`). It is the server's answer, shown
  verbatim - the CLI never computes, widens or guesses a range itself.

Both fields are optional and nullable: `null`, an empty value, or a server that predates
Schema 1.6.0 simply prints no row. Neither field affects `risk.index` or any exit code.

### Risk Reasons

`risk.reasons` is the server's own explanation of the assessment it just returned - the
CLI renders it and **never derives, infers, or invents a reason** from the flags it can
see. `flags.tor: true` is not enough to claim `TOR_EXIT_NODE`; only the server can say
whether an address is an exit node or an ordinary relay, and the CLI prints whichever it
actually sent.

```text
Risk Reasons
Residential Proxy Detected    high
```

Reasons are **not proof of fraud or malicious activity**. `VPN_DETECTED` means a VPN was
detected, nothing more. Nor are they all negative: `VERIFIED_SEARCH_CRAWLER`,
`PUBLIC_INFRASTRUCTURE` and `RESIDENTIAL_NETWORK` are exactly the reasons an address
scores _well_, which is why the block is called `Risk Reasons` and not "threats".

```text
Risk Reasons
Verified Search Crawler       info
Public Infrastructure         info
```

Each reason carries a `code`, a `category` and a `severity`. The default output shows a
readable label (`Residential Proxy Detected`) and the severity; `--json` / `--jsonl`
always carry the raw machine values (`RESIDENTIAL_PROXY_DETECTED`, `anonymity`, `high`).
The vocabulary is **additive** - the API can introduce new codes at any time, and an
already-installed CLI renders an unfamiliar one rather than failing or hiding it.

Reasons are display-only: they never affect `risk.index`, `--fail-below`, `--fail-on`, or
the exit code. A server that predates the field simply omits it, and the section is not
shown when there is nothing to explain.

### Location

`location` is **network-level IP geolocation**: where the address is registered and
routed. As an IP geolocation CLI, `netriskscan check` reports this network-level data
only - it is **not** device or GPS location, and not the precise physical location of
whoever is using the address - a city can be the operator's aggregation point rather than
the user's town.

```text
Location
Country           United States (US)
Region            Illinois (IL)
City              Chicago
Continent         North America (NA)
Postal Code       60666
Coordinates       41.8781, -87.6298
Time Zone         America/Chicago
```

Every field is independently optional. Geo resolution is often partial, and the CLI shows
only what the server actually resolved rather than padding the block with placeholders -
a country-only result prints one row, and an address with no location at all prints no
`Location` section at all:

```text
Location
Country           Germany (DE)
Time Zone         Europe/Berlin
```

Schema 1.6.0 extends the block with three more rows, each shown only when the server
resolved it:

- `Continent` - the UN geoscheme continent name and code, formatted exactly like
  `Country` and `Region` (`North America (NA)`).
- `Postal Code` - the data source's postal code, printed verbatim as a string. Leading
  zeros survive; it is never reformatted or parsed into a number.
- `Coordinates` - `latitude, longitude`, shown only when the server sent **both** as
  numbers. This is an **approximate network location**, not a device GPS fix, and a
  legitimate `0` coordinate is preserved (`0, 0` renders as `0, 0`).

Anycast networks (public DNS resolvers, some CDN edges), unlocatable addresses and
private/reserved addresses may return `null` for coordinates and postal code - an
anycast address has no single node position. The CLI then prints no row rather than a
fabricated value, and never completes, guesses or computes geography client-side.

Names and codes are server-owned strings, printed verbatim: never translated,
re-capitalized, or derived from one another. `location` has no effect on the risk
assessment or on any exit code.

### Addresses that can't be scored

Private, loopback, reserved, and other non-routable addresses still return `HTTP 200`,
but with `risk.assessmentGrade: "insufficient"` and `risk.index` / `risk.band` set to
`null`. The CLI shows this as:

```text
Index             N/A
Band              N/A
Assessment        insufficient

This address could not be reliably assessed.
```

This is a normal, successful response - the CLI's default exit code stays `0` unless
you opt into CI policy checks with `--fail-below` (see [CI/CD](#cicd)).

### Options

| Option                 | Description                                                              |
| ---------------------- | ------------------------------------------------------------------------ |
| `--api-key <key>`      | API key for this call, overrides the environment and OS credential store |
| `--base-url <url>`     | Override the API base URL (advanced)                                     |
| `--json`               | Machine-readable JSON output (see [JSON output](#json-output))           |
| `--verbose`            | Also print rate limit, quota, and request id                             |
| `--debug`              | Print a stack trace / extra detail on failure                            |
| `--timeout <ms>`       | Request timeout in milliseconds (default `10000`)                        |
| `--max-retries <n>`    | Max automatic retries for `429`/`503` (default `3`)                      |
| `--fail-below <index>` | CI gate: exit non-zero if `risk.index` is below this threshold           |
| `--fail-on <flag>`     | CI gate: exit non-zero if the given flag is `true` (repeatable)          |

## Usage & quota

```bash
npx netriskscan-cli usage
npx netriskscan-cli quota
```

Both commands call `GET /v1/usage` with a key that has `usage:read`. They show the
current plan, monthly limit, used and remaining units, percentage used, period
start and reset time, and requests per minute. View subscription status and batch
entitlement in the [Developer Console](https://www.netriskscan.com/developer/billing).

Human lookup output warns at 80% and 95% using the lookup's quota headers. The CLI
suppresses repeats by key, reported limit, and threshold. It rearms warnings when it
observes usage below the threshold or learns a new quota period from `usage`.
At exhaustion the CLI displays quota details, reset time when available, and an
upgrade link. `check --json` includes these details in the error object.

## Upgrade & billing

```bash
npx netriskscan-cli upgrade
npx netriskscan-cli billing
```

`upgrade` opens the official plans page. `billing` opens the Developer Console for
subscriptions, invoices, and payment management. Sign in with the developer account
that owns the CLI key. After checkout, run `npx netriskscan-cli quota` with the same
key to read the effective plan and limits. Confirming payment from the CLI requires a
backend billing transaction API. CI, pipelines, and `--json` mode return a browser
action URL with a nonzero exit status.

## Batch processing

```bash
netriskscan batch <file> [options]
```

Use `netriskscan batch` as a batch IP lookup CLI or bulk IP reputation checker: point
it at a file of one IP per line and get a risk result for every address, with
concurrency control and JSONL output for pipelines.

The CLI sends one authenticated `GET /v1/ip-risk/{ip}` request per valid address
and retains input order. The separate server-side batch endpoint is documented in
the [Developer API reference](https://www.netriskscan.com/developer/docs).

Input is one IP per line; blank lines and lines starting with `#` are ignored:

```text
# ips.txt
1.1.1.1
8.8.8.8
9.9.9.9
2606:4700:4700::1111
```

```bash
netriskscan batch ips.txt
cat ips.txt | netriskscan batch -
netriskscan batch ips.txt --concurrency 10 --jsonl > results.jsonl
```

### Concurrency

```bash
netriskscan batch ips.txt --concurrency 5   # default
netriskscan batch ips.txt --concurrency 10
```

Concurrency defaults to a conservative `5` and is capped at `20` regardless of what you
pass - it is never unbounded. Make sure the concurrency you choose complies with the
limits shown in your NetRiskScan Developer Dashboard for your plan.

After a definitive credential or monthly quota refusal, the CLI stops starting
lookups. In-flight lookups can finish. Every IP retains its result row. Unstarted
lookups report `attempted: false` and can be selected for a later run.

### Options

| Option              | Description                                                             |
| ------------------- | ----------------------------------------------------------------------- |
| `--api-key <key>`   | API key for this run, overrides the environment and OS credential store |
| `--base-url <url>`  | Override the API base URL (advanced)                                    |
| `--concurrency <n>` | Concurrent requests (default `5`, max `20`)                             |
| `--jsonl`           | Newline-delimited JSON output (see [JSONL output](#jsonl-output))       |
| `--timeout <ms>`    | Per-request timeout in milliseconds (default `10000`)                   |
| `--max-retries <n>` | Max automatic retries per request for `429`/`503` (default `3`)         |

## JSON output

Add `--json` to turn `check` into a JSON IP lookup CLI for scripts and pipelines:

```bash
netriskscan check 1.1.1.1 --json
```

Prints exactly the API response body as JSON, with `null` preserved as `null` (never
coerced to `false`, `0`, or a string):

```json
{
  "requestId": "req_example",
  "risk": {
    "index": 95,
    "band": "excellent",
    "assessmentGrade": "complete",
    "reasons": [{ "code": "VERIFIED_SEARCH_CRAWLER", "category": "identity", "severity": "info" }]
  },
  "network": {
    "type": "public_infrastructure",
    "profile": "search_crawler",
    "service": "Googlebot",
    "connectionType": "direct",
    "asn": "AS15169",
    "organization": "Google LLC",
    "domain": "google.com",
    "range": "66.249.66.0/24"
  },
  "location": {
    "countryCode": "US",
    "country": "United States",
    "regionCode": "CA",
    "region": "California",
    "city": "Mountain View",
    "timeZone": "America/Los_Angeles",
    "continentCode": "NA",
    "continent": "North America",
    "postalCode": "94043",
    "latitude": 37.422,
    "longitude": -122.084
  },
  "flags": {
    "proxy": false,
    "proxyType": null,
    "vpn": false,
    "tor": false,
    "datacenter": false,
    "scanner": null,
    "abuse": false,
    "searchCrawler": true,
    "searchCrawlerName": "Googlebot"
  }
}
```

`risk.reasons`, `location`, `flags.proxyType` (when `flags.proxy` is `true`),
`flags.searchCrawler`, and `flags.searchCrawlerName` carry the server's raw machine values
in `--json`/`--jsonl` - e.g. `"RESIDENTIAL_PROXY_DETECTED"` and `"residential_proxy"`,
never the `Residential Proxy Detected` / `Residential Proxy` labels shown in the default
terminal output. A server that predates these fields simply omits the keys; the CLI does
not synthesize them.

The Schema 1.6.0 fields (`network.domain`, `network.range`, `location.continentCode`,
`location.continent`, `location.postalCode`, `location.latitude`, `location.longitude`)
pass through the same way: `null` stays `null` (never `0`, `false` or `""`), a legitimate
`0` coordinate stays `0`, and `postalCode` stays a string.

In `--json` mode there is no spinner, no ANSI color, and no banner - stdout carries only
the JSON. Errors always go to stderr, so this composes cleanly:

```bash
netriskscan check 1.1.1.1 --json | jq '.risk.index'
```

## JSONL output

```bash
netriskscan batch ips.txt --jsonl
```

One JSON object per line, one line per input IP:

```json
{"ip":"1.1.1.1","ok":true,"result":{"requestId":"req_...","risk":{...,"reasons":[...]},"network":{...},"location":{...},"flags":{...}}}
{"ip":"8.8.8.8","ok":true,"result":{...}}
{"ip":"bad-ip","ok":false,"error":{"code":"invalid_ip","message":"..."}}
```

Designed for `netriskscan batch ips.txt --jsonl > results.jsonl` and downstream
line-oriented processing (`jq`, `grep`, log pipelines, etc.). A failed IP never causes
the output for the other IPs to be dropped. A command-level failure emits one line with an `error` object.

The envelope (`ip`, `ok`, `result` / `error`) belongs to the CLI; everything under
`result` is the API response verbatim, so `location`, `risk.reasons` and the Schema 1.6.0
network/geo fields (`domain`, `range`, continent, postal code, coordinates) appear there
untouched. The default batch table deliberately stays narrow - it grows no country, city,
domain, range or reason columns - so use `--jsonl` when you need the full record.

## CI/CD

Configure `NETRISKSCAN_API_KEY` as a masked secret in your CI provider. For GitHub Actions:

```yaml
- run: npx --yes netriskscan-cli check 8.8.8.8 --json --fail-below 60
  env:
    NETRISKSCAN_API_KEY: ${{ secrets.NETRISKSCAN_API_KEY }}
```

JSON, JSONL, CI, and non-TTY invocations skip browser setup. A missing key fails
with exit code `3` and the machine-readable code `api_key_required`.

`--fail-below` and `--fail-on` turn `check` into an IP reputation CI check: use it
with policy flags as a build/deploy gate:

```bash
netriskscan check "$TARGET_IP" --fail-below 60
netriskscan check "$TARGET_IP" --fail-on tor --fail-on proxy
```

Rules:

- `risk.index >= threshold` → exit `0`
- `risk.index < threshold` → exit `6` (CI policy failed)
- `risk.index == null` (address could not be assessed) → exit `7`, a distinct code from
  a normal policy failure
- `--fail-on <flag>` only trips on an explicit `true`. A `null` (unknown) value is never
  treated as a hit - that would silently turn "we don't know" into "blocked".

## Environment variables

| Variable               | Description                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `NETRISKSCAN_API_KEY`  | Developer API key from your secret manager. Takes precedence over the OS credential store.                |
| `NETRISKSCAN_BASE_URL` | Advanced: set an alternate API base URL. Only explicitly supplied keys are used with alternate endpoints. |

## Exit codes

| Code | Meaning                                                             |
| ---- | ------------------------------------------------------------------- |
| `0`  | Success                                                             |
| `1`  | General CLI error                                                   |
| `2`  | Invalid CLI argument                                                |
| `3`  | Authentication / authorization failure                              |
| `4`  | API request failure                                                 |
| `5`  | Rate limit or monthly quota exceeded                                |
| `6`  | CI policy failed (`--fail-below` / `--fail-on`)                     |
| `7`  | Assessment unavailable (`--fail-below` used against a `null` index) |

These codes are stable and part of the CLI's public contract.

## API errors

With `--json` the CLI emits an error object on stdout:

```json
{
  "error": {
    "code": "quota_exceeded",
    "message": "API quota exceeded.",
    "status": 429,
    "requestId": "req_8f3ab21c9d",
    "quota": { "used": 5000, "limit": 5000, "remaining": 0 },
    "resetAt": "2027-01-01T00:00:00Z",
    "upgradeUrl": "https://www.netriskscan.com/pricing.html"
  }
}
```

Known error codes:

| HTTP status                                                                 | `error.code`              | Meaning                                                                       |
| --------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| 400                                                                         | `invalid_ip`              | The address is not a valid IPv4/IPv6 address                                  |
| 400                                                                         | `invalid_request`         | Unsupported query parameter, or request too large                             |
| 400                                                                         | `unsupported_parameter`   | e.g. `forceRefresh` / `force_refresh` / `refresh` - not supported             |
| 401                                                                         | `invalid_api_key`         | Missing/malformed `Authorization` header, or key doesn't exist (auto-recovers in interactive mode) |
| 403                                                                         | `api_key_disabled`        | Key or account disabled/restricted (stops without re-login)                   |
| 403                                                                         | `scope_not_allowed`       | Key lacks the scope required for this endpoint                                |
| 404                                                                         | `not_found`               | Unknown path                                                                  |
| 404                                                                         | `feature_not_available`   | Endpoint is unavailable                                                       |
| 429                                                                         | `rate_limit_exceeded`     | Per-minute request limit exceeded                                             |
| 429                                                                         | `quota_exceeded`          | Monthly quota exhausted                                                       |
| 503                                                                         | `temporarily_unavailable` | Transient rate-limit and service errors may be retried using `Retry-After` or |
| exponential backoff. Monthly exhaustion (`quota_exceeded` in OpenAPI, also  |
| recognized as `monthly_quota_exceeded`) and authentication errors are never |
| retried. Use `error.code` to distinguish failures that share an exit code.  |
| Pass `--debug` to `check` or `usage` for technical details in human output. |

## Rate limits & quota

Authenticated IP lookups carry rate-limit and quota headers:

| Header                                                              | Meaning                                             |
| ------------------------------------------------------------------- | --------------------------------------------------- |
| `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset` | Per-minute limit                                    |
| `X-Quota-Limit` / `X-Quota-Used` / `X-Quota-Remaining`              | Monthly quota                                       |
| `X-Request-Id`                                                      | Request trace id (echoes yours, or a generated one) |
| `Retry-After`                                                       | Present on `429` responses                          |

See them with:

```bash
netriskscan check 1.1.1.1 --verbose
```

```text
Rate limit    118 / 120 remaining
Quota         37,550 / 50,000 remaining
Request ID    req_xxxxxxxx
```

## SDK usage

The package also exports `NetRiskScanClient` and its response and error types for direct
Node.js/TypeScript integration. The CLI and SDK use the same API client and response contract:

Supply `apiKey` to use the Developer API and read the account's quota:

```ts
import { NetRiskScanClient, NetRiskScanApiError } from "netriskscan-cli";

const client = new NetRiskScanClient({
  apiKey: process.env.NETRISKSCAN_API_KEY,
  timeout: 10000,
  maxRetries: 3,
});

try {
  const { data, meta } = await client.checkIp("1.1.1.1");
  console.log(data.risk.index, data.risk.band, data.flags.vpn);
  console.log(meta.rateLimit.remaining, meta.quota.remaining);
} catch (err) {
  if (err instanceof NetRiskScanApiError) {
    console.error(`${err.code}: ${err.message} (requestId=${err.requestId})`);
  } else {
    throw err;
  }
}
```

```ts
const usage = await client.getUsage();
console.log(usage.data.units.remaining);
```

The response types are exported too, including `IpLocation` and `RiskReason`:

```ts
import type { IpRiskResponse, IpLocation, RiskReason } from "netriskscan-cli";

const { data } = await client.checkIp("66.249.87.5");

for (const reason of data.risk.reasons ?? []) {
  console.log(reason.code, reason.severity);
}
console.log(data.location?.country ?? "unknown");
console.log(data.network.domain ?? "unknown");
console.log(data.network.range ?? "unknown");

// Coordinates are a pair: both numbers or both null (anycast). 0 is a real coordinate.
const { latitude, longitude } = data.location ?? {};
if (typeof latitude === "number" && typeof longitude === "number") {
  console.log("approximate network position:", latitude, longitude);
}
```

Both are optional on `IpRiskResponse`, and every field inside `IpLocation` is nullable: an
older server omits them entirely, and a newer one can resolve a country without a city.
`RiskReason.code` / `category` / `severity` are plain `string`s on purpose, so a reason
code added server-side after your build still type-checks and still renders.

Schema 1.6.0 adds `network.domain` / `network.range` and `IpLocation.continentCode` /
`continent` / `postalCode` / `latitude` / `longitude`. All seven are optional and nullable
(`field?: T | null`): an older server omits them, a newer one can send `null`, and the
coordinate pair is either both numbers or both `null` (an anycast network has no single
node position). `postalCode` is a string, and `0` coordinates are legitimate values - read
them with a type check, never a truthiness check.

See [examples/](examples/) for runnable scripts.

## Security

- Google authorization displays a redacted key identifier. Use `auth key` to view a saved key explicitly.
  Error output and browser URLs omit the API key.
- There is no telemetry: **the CLI does not collect usage analytics or telemetry** of any
  kind, in any version.
- If `--debug` needs to show an authorization value, it is redacted
  (`Bearer nrs_live_abcd****1234`) - never printed in full.
- Prefer `export NETRISKSCAN_API_KEY=...` over passing `--api-key` inline, to keep the
  key out of shell history and process listings where practical.
- See [SECURITY.md](SECURITY.md) for how to report vulnerabilities and what to do if a
  key leaks.

## Developer API

|                 |                                                                  |
| --------------- | ---------------------------------------------------------------- |
| Base URL        | `https://api.netriskscan.com`                                    |
| Current version | `v1` (path prefix `/v1`, **not** `/api/v1`)                      |
| Response schema | IP Intelligence Schema 1.6.0 (additive; older servers supported) |

This is a completely separate system from the netriskscan.com website's internal
`/api/public/*` endpoints - different auth, different response shapes, no compatibility
guarantees between the two. `netriskscan-cli` only ever calls `/v1/*`.

Endpoints called by the CLI:

- `GET /v1/ip-risk/{ip}` with `ip-risk:read`
- `GET /v1/usage` with `usage:read`
- `POST /v1/cli/authorization/loopback` and its exchange and acknowledgement endpoints
  for automatic Google sign-in

### Loopback authorization contract

The CLI sends `transactionId`, `installationId`, `state`, `redirectUri`,
`codeChallenge` (S256), and `publicKey` (base64 DER SPKI) in the start request.
Query commands add `operation: "check"` or `operation: "usage"`. The
`auth login` command requests `check` access.
The server returns `flow: "loopback"`, `transactionId`, `expiresAt`, and the
`https://www.netriskscan.com/developer/cli/loopback` browser URL
with `#transactionId=<id>&state=<state>`. The registered redirect URI uses an
ephemeral port on `http://127.0.0.1` and the exact path `/oauth/callback`.

After Google verifies the account, the server creates or links the Developer
account and redirects to the registered URI with `state` and a one-time `code`
(32 bytes encoded as base64url). It can instead return `state` and an OAuth
`error` such as `access_denied`. The CLI exchanges the code by posting
`{ codeVerifier, authorizationCode }` to `/v1/cli/authorization/loopback/{id}/exchange`.
The server verifies the PKCE proof, expiry, and code use. Query authorization
returns `access_token` with `accessToken` and `accessTokenExpiresAt`. The token
inherits the selected key's scopes and the account's quota. If the account has
no eligible key, the CLI reports the authorization error. For requests without
`operation`, the server can issue an installation-bound key when the account
has no active key. An `issued` response contains
`accountEmail`, `keyId`, `encryptedApiKey` (base64), `encryption: "RSA-OAEP-256"`,
and `expiresAt`. An `existing` response identifies an active account key and carries
no ciphertext. The code is redeemable once. After saving or finding the matching
key, the CLI acknowledges delivery.

The [OpenAPI contract](https://www.netriskscan.com/assets/paid-api-v1.yaml) also
documents the server-side batch endpoint. Key creation, rotation, and revocation
are available in the Developer Console.

See the official [Methodology](https://www.netriskscan.com/methodology.html) page for
how the NetRiskScan Index itself is computed (this project does not - and will not -
reimplement that logic client-side).

## FAQ

### How do I look up an IP address from the command line?

Run `npx netriskscan-cli check <ip>` with a Developer API key. See [Quick start](#quick-start).

### How do I check IP reputation from a terminal?

`netriskscan check <ip>` prints the NetRiskScan Index, band, network and signal data
for that address. See [IP risk check](#ip-risk-check).

### How do I check an IP risk score using the CLI?

The `Index` and `Band` fields in `netriskscan check` output are the risk score;
`--fail-below <index>` turns that score into a CI/CD gate. See [CI/CD](#cicd).

### How do I detect proxy, VPN or Tor IPs from the command line?

`netriskscan check <ip>` reports `Proxy`, `VPN` and `Tor` as independent signals in
the `Signals` block, plus a `Proxy Type` classification when a proxy is detected. See
[Proxy, VPN and Tor Signals](#proxy-vpn-and-tor-signals).

### Can the CLI detect Tor exit nodes?

It reports the `Tor` signal and, when the API includes a Tor-exit-specific risk
reason, prints it under `Risk Reasons` - the CLI only relays what the server
verifies, it never infers exit-node status locally. See [Risk Reasons](#risk-reasons).

### How do I check multiple IP addresses in bulk?

`netriskscan batch ips.txt` reads one IP per line and runs a client-side batch against
the Developer API with controlled concurrency. See [Batch processing](#batch-processing).

### Can I get IP lookup results as JSON?

Yes - `netriskscan check <ip> --json` prints the raw API response, and
`netriskscan batch ips.txt --jsonl` prints one JSON object per line. See
[JSON output](#json-output) and [JSONL output](#jsonl-output).

### Does NetRiskScan CLI work without an API key?

Interactive Google authorization gives query commands temporary access when the
account has an eligible key. For unattended runs, set
`NETRISKSCAN_API_KEY` before running the command.

## Official resources

- [NetRiskScan](https://www.netriskscan.com) - web-based IP reputation and network
  intelligence
- [NetRiskScan methodology](https://www.netriskscan.com/methodology.html) - how the
  NetRiskScan Index and assessment model work
- [netriskscan-cli on npm](https://www.npmjs.com/package/netriskscan-cli)
- [GitHub repository](https://github.com/TeamQQ/netriskscan-cli)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
