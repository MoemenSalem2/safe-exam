# SafeExam Monitoring Stack (Opt-In)

Provides loopback-only Prometheus and Grafana containers for scraping `/api/v1/metrics` without modifying existing UAT or production stacks.

## Prerequisites

1. Create local secret files (never commit real secrets; keep `infrastructure/monitoring/secrets/` gitignored or outside the repository):
   - `metrics_token`: exact value matching the backend `METRICS_TOKEN` environment variable.
   - `grafana_admin_password`: strong password for Grafana's initial admin account.
2. Ensure the backend container is attached to the `safe_exam_monitoring` network (or adjust `targets` in `prometheus.yml` to reach the backend over a private internal network).
3. Keep `/api/v1/metrics` blocked from public reverse proxies (`nginx.conf`, `nginx.uat.conf`, and `Caddyfile.example` deny public access).

## Launch

```bash
docker compose -f infrastructure/monitoring/docker-compose.monitoring.yml up -d
```

- Prometheus: `http://127.0.0.1:9090`
- Grafana: `http://127.0.0.1:3001` (add `http://prometheus:9090` as a Prometheus data source)

## Alerts

`alert-rules.yml` defines rules for backend downtime, HTTP 5xx error spikes, database/Redis disconnection, elevated p95 latency, high RSS memory, and stale backups (>26h). Wire Alertmanager or Grafana Alerting to your institutional on-call channel.
