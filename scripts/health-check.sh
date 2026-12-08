#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/common.sh"

HEALTH_URL="${AGENTBUS_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
DISK_WARN_PERCENT="${DISK_WARN_PERCENT:-90}"
DISK_PATH="${DISK_PATH:-/}"
CURL_TIMEOUT="${CURL_TIMEOUT:-10}"
STATE_FILE="${STATE_FILE:-/var/lib/agentbus/health-state}"
failures=()

if ! [[ "$DISK_WARN_PERCENT" =~ ^[1-9][0-9]?$|^100$ ]]; then
	fail "DISK_WARN_PERCENT must be an integer from 1 to 100"
fi

if curl --fail --silent --show-error --max-time "$CURL_TIMEOUT" "$HEALTH_URL" >/dev/null; then
	log "Health endpoint is responding: $HEALTH_URL"
else
	failures+=("Health endpoint failed: $HEALTH_URL")
fi

if disk_output="$(df -P "$DISK_PATH" 2>&1)"; then
	disk_percent="$(printf '%s\n' "$disk_output" | awk 'NR == 2 {gsub(/%/, "", $5); print $5}')"
else
	disk_percent=""
fi

if ! [[ "$disk_percent" =~ ^[0-9]+$ ]]; then
	failures+=("Could not read disk usage for $DISK_PATH")
elif (( disk_percent >= DISK_WARN_PERCENT )); then
	failures+=("Disk usage is ${disk_percent}% on $DISK_PATH (limit ${DISK_WARN_PERCENT}%)")
else
	log "Disk usage is ${disk_percent}% on $DISK_PATH"
fi

if (( ${#failures[@]} > 0 )); then
	message="$(printf '%s; ' "${failures[@]}")"
	write_state "$STATE_FILE" "unhealthy $(date -Is): $message"
	notify "$message" || log "Notification command failed"
	LOG_LEVEL=ERROR log "$message"
	exit 1
fi

write_state "$STATE_FILE" "healthy $(date -Is)"
