#!/usr/bin/env bash
# Usage: run.sh <throwaway database name>. Uses the PG* environment variables; never point it at Supabase.
# Applies the links sector first (it is already live), then the client's package, then the group files.
set -euo pipefail
cd "$(dirname "$0")/../../migrations"
db="$1"
run() { PGOPTIONS="-c client_min_messages=warning" psql -qX -v ON_ERROR_STOP=1 -d "$db" -f "$1"; }
dropdb --if-exists "$db" && createdb "$db"
run ../tests/links-groups/00_stub.sql
for f in 202612{21,22,23,24,25,26}*links_* 20261222090000*; do echo "$f"; done | sort | while read -r f; do run "$f"; done
for f in 20261217150000* 202612*restructuring* 20261223100000* 202612271[02]*; do echo "$f"; done | sort | while read -r f; do run "$f"; done
psql -qXAt -d "$db" -f ../tests/links-groups/10_groups.test.sql 2>&1 | grep -v '^$'
