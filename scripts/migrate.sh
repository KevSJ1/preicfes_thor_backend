#!/usr/bin/env bash
# Aplica las migraciones de SQL/migrations/ al contenedor `db` de docker compose (todas son idempotentes).
# Uso: ./scripts/migrate.sh        (desde la raíz del proyecto, en el VPS)
set -euo pipefail
cd "$(dirname "$0")/.."
for file in SQL/migrations/*.sql; do
  echo "→ $file"
  docker compose exec -T db psql -U preicfes_app -d preicfes -v ON_ERROR_STOP=1 -q < "$file"
done
echo "Migraciones aplicadas."
