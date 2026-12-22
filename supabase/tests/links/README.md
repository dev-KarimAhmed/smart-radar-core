# Links sector migration tests (اختبارات هجرات قطاع الروابط)

Throwaway-Postgres checks for the `20261216*_links_phase1_*` migrations. They never touch Supabase.

```bash
createdb links_test
psql -v ON_ERROR_STOP=1 -d links_test -f supabase/tests/links/00_live_stub.sql
psql -v ON_ERROR_STOP=1 -d links_test -f supabase/migrations/20261216120000_links_phase1_schema_baseline.sql
psql -v ON_ERROR_STOP=1 -d links_test -f supabase/migrations/20261216120000_links_phase1_schema_baseline.sql  # idempotent
psql -v ON_ERROR_STOP=1 -d links_test -f supabase/tests/links/05_live_flush_stub.sql
psql -v ON_ERROR_STOP=1 -d links_test -f supabase/migrations/20261216121000_links_phase1_hardening.sql
psql -d links_test -f supabase/tests/links/10_phase1.test.sql
```

Every `NOTICE` must start with `OK:`.
