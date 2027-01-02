#!/usr/bin/env bash
# Wait for the job's throwaway Postgres (service "db"), then roles, migrations and test data, as ci.yml does.
set -euo pipefail
UP=0
for _ in $(seq 1 60); do if (exec 3<>/dev/tcp/db/5432) 2>/dev/null; then UP=1; break; fi; sleep 2; done
[ "$UP" = 1 ] || { echo "Postgres did not answer within 2 minutes"; exit 1; }
npx prisma db execute --file prisma/sql/ci-roles.sql
npx prisma migrate deploy
npx tsx prisma/seed/test-fixtures.ts
