# Local Development Infrastructure

This directory provides Docker Compose definitions for running local PostgreSQL 16 and Redis 7 services.

## Services

| Service        | Image                | Local Port       | Volume                 | Healthcheck      |
| :------------- | :------------------- | :--------------- | :--------------------- | :--------------- |
| **PostgreSQL** | `postgres:16-alpine` | `127.0.0.1:5432` | `safe_exam_pg_data`    | `pg_isready`     |
| **Redis**      | `redis:7-alpine`     | `127.0.0.1:6379` | `safe_exam_redis_data` | `redis-cli ping` |

> [!IMPORTANT]
> Both services are explicitly bound to the loopback interface (`127.0.0.1`) to ensure they are never exposed to external network interfaces.

## Operational Commands

### Start Services in Background

```bash
npm run docker:up
# Or directly:
docker compose -f infrastructure/docker/docker-compose.yml up -d
```

### Check Container Status & Health

```bash
docker compose -f infrastructure/docker/docker-compose.yml ps
```

### View Live Logs

```bash
npm run docker:logs
# Or directly:
docker compose -f infrastructure/docker/docker-compose.yml logs -f
```

### Stop Services (Preserving Volumes)

```bash
npm run docker:down
# Or directly:
docker compose -f infrastructure/docker/docker-compose.yml down
```

### Tear Down Everything (Including Volumes - Destructive)

```bash
docker compose -f infrastructure/docker/docker-compose.yml down -v
```
