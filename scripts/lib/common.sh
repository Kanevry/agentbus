#!/usr/bin/env bash

set -o pipefail

log() {
	printf '%s [%s] %s\n' "$(date -Is)" "${LOG_LEVEL:-INFO}" "$*" >&2
}

fail() {
	LOG_LEVEL=ERROR log "$*"
	exit 1
}

write_state() {
	local state_file="$1"
	local value="$2"
	local state_dir
	local temp_file

	state_dir="$(dirname "$state_file")"
	umask 077
	mkdir -p "$state_dir" || return 1
	temp_file="$(mktemp "${state_file}.XXXXXX")" || return 1
	if ! printf '%s\n' "$value" > "$temp_file"; then
		rm -f -- "$temp_file"
		return 1
	fi
	mv -f -- "$temp_file" "$state_file"
}

notify() {
	local message="$1"

	if [[ -z "${NOTIFY_COMMAND:-}" ]]; then
		return 0
	fi
	if [[ ! -x "$NOTIFY_COMMAND" ]]; then
		LOG_LEVEL=ERROR log "NOTIFY_COMMAND is not executable: $NOTIFY_COMMAND"
		return 1
	fi
	"$NOTIFY_COMMAND" "$message"
}
