# Captain groups tests (اختبارات مجموعات الكباتن)

Throwaway-Postgres checks for the client's group package together with `20261227100000_links_groups_replace_nuclei.sql`
and `20261227120000_client_package_access_hardening.sql`. They never touch Supabase.

```bash
PGHOST=/path/to/socket PGUSER=postgres supabase/tests/links-groups/run.sh groups_test
```

The database named is dropped and created again. Every line must contain `OK:` (62 checks).
`links-phase3/30_nuclei` and `40_distribution` describe the older migrations on their own; run them without the files above.
