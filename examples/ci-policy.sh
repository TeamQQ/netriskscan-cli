#!/usr/bin/env bash
# Example CI gate: fail the build if the target IP looks risky.
#
# Usage: TARGET_IP=1.2.3.4 ./examples/ci-policy.sh
#
# Supply NETRISKSCAN_API_KEY through your CI provider's secret manager.
set -euo pipefail

: "${TARGET_IP:?Set TARGET_IP to the address you want to check}"
: "${NETRISKSCAN_API_KEY:?Set NETRISKSCAN_API_KEY from your CI secrets}"

netriskscan check "$TARGET_IP" --fail-below 60 --fail-on tor --fail-on proxy
