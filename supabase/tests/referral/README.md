# Referral & favorites migration tests

Throwaway-Postgres checks for the `20261207*_referral_*` migrations. They never touch Supabase.

`00_live_stub.sql` recreates only the tables, grants and policies these migrations depend on, as they
were on the live project on 2026-12-07. Run against an empty local Postgres 15+:

```bash
createdb referral_test
psql -d referral_test -f supabase/tests/referral/00_live_stub.sql
for f in supabase/migrations/20261207*_referral_*.sql; do psql -v ON_ERROR_STOP=1 -d referral_test -f "$f"; done
psql -d referral_test -f supabase/tests/referral/10_phase1_phase2.test.sql
```

Every `NOTICE` must start with `OK:`. Run `20_phase3.test.sql` on a fresh database (same setup).
