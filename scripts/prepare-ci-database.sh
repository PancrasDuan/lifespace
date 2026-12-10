#!/usr/bin/env bash
set -euo pipefail
if [[ ! -x /usr/lib/postgresql/17/bin/initdb ]]; then
  sudo apt-get update
  sudo apt-get install -y postgresql-common
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  sudo apt-get update
  sudo apt-get install -y postgresql-17
fi
/usr/lib/postgresql/17/bin/postgres --version
mkdir -p .cache/postgrest
curl --fail --location --retry 2 --max-time 120 https://github.com/PostgREST/postgrest/releases/download/v13.0.7/postgrest-v13.0.7-linux-static-x86-64.tar.xz --output .cache/postgrest/postgrest.tar.xz
printf '%s  %s\n' '4153f81ccc40e7b735edc89cd84b49da25ba27eb37d57c7f6a82c9005a0b762b' '.cache/postgrest/postgrest.tar.xz' | sha256sum --check
tar -xJf .cache/postgrest/postgrest.tar.xz -C .cache/postgrest
PLAYWRIGHT_BROWSERS_PATH=.cache/playwright npx playwright install --with-deps chromium
