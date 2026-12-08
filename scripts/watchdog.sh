#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/common.sh"

SYSTEMD_UNIT="${SYSTEMD_UNIT:-}"
DOCKER_CONTAINER="${DOCKER_CONTAINER:-}"
STATE_FILE="${STATE_FILE:-/var/lib/agentbus/health-state}"
RECOVERY_WAIT_SECONDS="${RECOVERY_WAIT_SECONDS:-5}"

if [[ -n "$SYSTEMD_UNIT" && -n "$DOCKER_CONTAINER" ]]; then
	fail "Set only one of SYSTEMD_UNIT or DOCKER_CONTAINER"
fi
if ! [[ "$RECOVERY_WAIT_SECONDS" =~ ^[0-9]+$ ]]; then
	fail "RECOVERY_WAIT_SECONDS must be a nonnegative integer"
fi

if "$SCRIPT_DIR/health-check.sh"; then
	exit 0
fi

write_state "$STATE_FILE" "recovery-attempt $(date -Is)"
if [[ -n "$SYSTEMD_UNIT" ]]; then
	if ! [[ "$SYSTEMD_UNIT" =~ ^[A-Za-z0-9_.@:-]+\.service$ ]]; then
		fail "SYSTEMD_UNIT must be a systemd .service unit name"
	fi
	log "Health check failed; restarting systemd unit $SYSTEMD_UNIT"
	systemctl restart "$SYSTEMD_UNIT" || fail "Could not restart systemd unit $SYSTEMD_UNIT"
elif [[ -n "$DOCKER_CONTAINER" ]]; then
	if ! [[ "$DOCKER_CONTAINER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
		fail "DOCKER_CONTAINER must be a container name or ID"
	fi
	log "Health check failed; restarting Docker container $DOCKER_CONTAINER"
	docker restart "$DOCKER_CONTAINER" >/dev/null || fail "Could not restart Docker container $DOCKER_CONTAINER"
else
	fail "Health check failed; set SYSTEMD_UNIT or DOCKER_CONTAINER to enable recovery"
fi

sleep "$RECOVERY_WAIT_SECONDS"
"$SCRIPT_DIR/health-check.sh" || fail "Health check still failing after restart"
notify "AgentBus recovered successfully" || log "Notification command failed"
log "Recovery succeeded"
