# Self-healing scripts

The scripts in `scripts/` provide a small Linux watchdog for an AgentBus HTTP health endpoint and disk usage. They use Bash, `curl`, `df`, and `awk`; recovery additionally requires `systemctl` or Docker. The scripts do not install services, change infrastructure, or restart anything unless a recovery target is explicitly configured.

## Configure

Set the environment for the cron user or its protected environment file:

| Variable | Default | Purpose |
|---|---|---|
| `AGENTBUS_HEALTH_URL` | `http://127.0.0.1:3000/api/health` | AgentBus health endpoint |
| `DISK_PATH` | `/` | Filesystem to monitor |
| `DISK_WARN_PERCENT` | `90` | Alert threshold (1–100) |
| `CURL_TIMEOUT` | `10` | Health request timeout in seconds |
| `STATE_FILE` | `/var/lib/agentbus/health-state` | Last health/recovery state |
| `SYSTEMD_UNIT` | unset | Optional `.service` to restart on failure |
| `DOCKER_CONTAINER` | unset | Optional Docker container name/ID to restart instead |
| `RECOVERY_WAIT_SECONDS` | `5` | Delay before the post-restart check |
| `NOTIFY_COMMAND` | unset | Optional executable receiving the alert as its sole argument |

Set exactly one of `SYSTEMD_UNIT` or `DOCKER_CONTAINER` to enable automatic recovery. If neither is configured, the watchdog records the failure and exits nonzero without restarting anything. Keep configuration files readable only by the service account; notification arguments may include health details.

The helper library at `scripts/lib/common.sh` provides timestamped logging, explicit errors, atomic state-file updates, and optional notification delivery.

## Run manually

```bash
AGENTBUS_HEALTH_URL=http://127.0.0.1:3000/api/health \
  SYSTEMD_UNIT=agentbus.service \
  scripts/watchdog.sh
```

For Docker, set `DOCKER_CONTAINER=agentbus` and leave `SYSTEMD_UNIT` unset. The watchdog first checks endpoint availability and disk usage; only a failed check triggers the configured restart. It then waits and repeats the health check. A failed recovery remains a nonzero exit so cron or the monitoring system can alert.

## Schedule every five minutes

Review and edit `scripts/cron/agentbus-watchdog` before installing it as `/etc/cron.d/agentbus-watchdog`. Replace `/path/to/agentbus`, choose the correct service/container, and set a least-privilege cron user. The example runs as root only to support systemd restart permissions; prefer a dedicated user with narrowly scoped service permissions where possible.

## Operational limits

- The health endpoint is a liveness check; it does not prove that downstream agents or external dependencies are healthy.
- Restart loops are possible if a dependency remains unavailable. Monitor the script's nonzero exit and logs, and disable automatic recovery if it worsens an outage.
- The optional notification command must be an executable path. The scripts never evaluate it as shell code.
- These scripts are templates, not a substitute for production monitoring or a tested recovery policy.
