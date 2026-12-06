# CMS deployment on srv1 (Coolify)

The production CMS is a **Coolify service**, not the `docker-compose.srv1.yml` file in this
repository. The file is a portable reference used by CI's compose/migration smoke test; the
running stack is `/data/coolify/services/ltabipqxfaajai7jeuc3g5eb/docker-compose.yml`
(Coolify DB `services` row id `9`).

> Read `/root/CLAUDE.md` on srv1 before changing anything. The live stores
> (`zaniziba.com`, `watchmid.com`, `ghaemsazan.com`) share this host. The proxy
> (`coolify-proxy`) is the only process on 80/443.

---

## 1. Topology

| Piece | Value |
| --- | --- |
| Host | srv1 `45.94.213.43` |
| Coolify service | `ltabipqxfaajai7jeuc3g5eb` (project `eshobe app`, environment `production`) |
| Web | `web-ltabipqxfaajai7jeuc3g5eb`, `127.0.0.1:3001` → container `3000`, mem 1024 MB |
| Public host | `cms.bizamiz.ir` (Coolify labels, `letsencrypt` DNS-01); `cms.eshobe.com` is a working alias via the `cms` router in `routes.yml` |
| Database | `db-ltabipqxfaajai7jeuc3g5eb`, `postgres:16-alpine`, data `/srv/appdata/eshobe-cms/pgdata` |
| Migrator | one-shot `migrate-ltabipqxfaajai7jeuc3g5eb`, `MIGRATE_DATABASE_URL` + `APP_DATABASE_ROLE`, `restart: 'no'` |
| Media | `/srv/appdata/eshobe-cms/media_uploads` → `/app/media` (Arvan bucket is the durable copy) |
| Pre-deploy dumps | `/srv/appdata/eshobe-cms/pre-deploy/` |
| Health check | `fetch('http://localhost:3000/api/domain-check')` must answer 404 |

The web process uses the restricted `DATABASE_URL` role; only the migrator gets
`MIGRATE_DATABASE_URL`. Never give web the privileged URL, never use `env_file` on web.

---

## 2. Release flow

1. **Merge to `main`.** `publish.yml` runs the whole `ci.yml` suite on that exact commit and
   publishes `ghcr.io/hamidnoshady/eshobe-cms:latest` plus the long-sha tag. The package is
   public; srv1 pulls through `ghcr-mirror.liara.ir` because ghcr.io layers are DPI-blocked.
2. **Get the image onto the host.** Prefer the CI tag. If the mirror has not caught up, use
   `/root/pull-ghcr-image-1ms.sh` (resumable) and confirm
   `docker image inspect ghcr.io/hamidnoshady/eshobe-cms:<sha>`.
3. **Check disk first.** `/` has been near 97%. A new image needs ~1.5 GB including the old
   one; do not prune a rollback tag you still need.
4. **Dump the database before the deploy.**
   ```bash
   ts=$(date -u +%Y%m%d-%H%M%S)
   docker exec db-ltabipqxfaajai7jeuc3g5eb sh -c \
     'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
     > /srv/appdata/eshobe-cms/pre-deploy/eshobe-cms-pre-<sha>-$ts.dump
   ls -lh /srv/appdata/eshobe-cms/pre-deploy/ | tail -3
   ```
5. **Pin the tested image** in the Coolify service (UI: edit the compose image for both `web`
   and `migrate`, then deploy). The service definition is mirrored in the Coolify DB, so a
   file-only edit is reverted by the next Coolify action. If editing by SQL, update **both**
   `docker_compose` and `docker_compose_raw` on row 9, then recreate from the file.
6. **Run the migrator before web** when the image carries new migrations:
   ```bash
   cd /data/coolify/services/ltabipqxfaajai7jeuc3g5eb
   docker compose up -d --no-deps migrate
   docker logs --tail 50 migrate-ltabipqxfaajai7jeuc3g5eb
   ```
   The migrator must exit 0 and leave schema `public` owned by `APP_DATABASE_ROLE`. A failed
   migrator blocks the new web start by design.
7. **Recreate web only:**
   ```bash
   docker compose up -d --no-deps web
   docker ps --filter name=web-ltabipqxfaajai7jeuc3g5eb
   ```
8. **Smoke test** (see §4). Record the digest/tag, dump path and result.
9. **Rollback** = pin the previous tag in both compose occurrences and recreate web. The
   previous image must still be local; re-pull it if it was pruned. Migrations are additive;
   a rollback that would cross a destructive migration needs a dump restore, not just an
   image swap.

For a docs-only change the migrator still runs (it is a no-op), so the procedure is the same.

---

## 3. What CI already guarantees

`ci.yml` runs lint, typecheck, build + import-map freshness, Docker build +
`tests/deployment/compose-smoke.sh` (migration gate, restricted runtime, failure path),
Vitest integration + ownership replay, and Playwright e2e. `ci-success` is the aggregate
gate. `publish.yml` calls it and will not publish without it. A merge is therefore the last
human decision; after that, only the deploy step moves production.

The CI compose smoke uses `docker-compose.srv1.yml`; keep its migration ownership assertions
and the restricted runtime env in sync with the live service. A change to the live compose
that is not reflected there is untested.

---

## 4. Post-deploy smoke

```bash
curl -s -o /dev/null -w 'admin %{http_code}\n' https://cms.bizamiz.ir/admin
curl -s -o /dev/null -w 'alias %{http_code}\n' https://cms.eshobe.com/admin
curl -s https://cms.bizamiz.ir/api/health | head -c 200; echo
curl -s -H 'Host: cms.bizamiz.ir' http://127.0.0.1:3001/api/domain-check | head -c 200; echo
docker logs --since 10m web-ltabipqxfaajai7jeuc3g5eb 2>&1 | grep -iE 'error|fatal|unhandled' | tail -20
```

For a theme-facing change also check one tenant descriptor and one showcase:

```bash
curl -s https://cms.bizamiz.ir/api/site -H 'Host: <tenant-domain>' | head -c 400
curl -sI https://<theme-key>.demo.bizamiz.ir/ | grep -i 'x-robots-tag'
```

`/api/domain-check` answering 404 on a loopback request is the health check, not a fault.

---

## 5. Backups and recovery

- There is **no scheduled CMS database backup** in Coolify. The pre-deploy dump above is the
  rollback point for a deploy, not a backup policy. Restoring a scheduled backup is an open
  host item (see `/root/CLAUDE.md`); do not claim a backup exists without checking.
- Media is in Arvan object storage (`sites/<id>/media/…`) and `/srv/appdata/eshobe-cms/media_uploads`;
  a database dump alone does not restore media.
- Restore only into an empty/known database, with the app stopped. `pg_restore` a custom-format
  dump; then run the migrator and verify ownership before starting web.
- Keep the previous image and the dump until the new release has been healthy for a full
  business day.

---

## 6. Common failures

| Symptom | Cause | Action |
| --- | --- | --- |
| Web unhealthy after deploy, logs show migration/ownership error | migrator failed or schema not reassigned | read the migrate log; fix ownership; do not start web on a failed migration |
| New image not found | tag not pulled (ghcr layer blocked) | pull through the 1ms script; confirm with `docker image inspect` |
| `502` on `cms.bizamiz.ir` | proxy/route or container down | check `docker ps`, Coolify labels, `coolify-proxy` logs |
| Admin redirects to the wrong origin | `CONTROL_PLANE_HOST` / `COOLIFY_FQDN` mismatch | fix env, recreate web |
| Tenant data missing after a restore | dump taken with the wrong role/database, or media not restored | restore the correct dump; media from object storage |
| Disk full during pull | image + old image exceed free space | free space deliberately; never prune the rollback tag |
