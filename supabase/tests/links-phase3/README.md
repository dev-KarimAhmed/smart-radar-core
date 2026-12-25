# Links sector phase 3 tests (اختبارات المرحلة الثالثة)

Throwaway-Postgres checks for `20261221090000_links_phase3_invites_groups.sql`. They never touch Supabase.

```bash
createdb p3
psql -v ON_ERROR_STOP=1 -d p3 -f supabase/tests/links-phase3/00_stub.sql
psql -v ON_ERROR_STOP=1 -d p3 -f supabase/migrations/20261221090000_links_phase3_invites_groups.sql
psql -v ON_ERROR_STOP=1 -d p3 -f supabase/migrations/20261221090000_links_phase3_invites_groups.sql  # idempotent
psql -d p3 -f supabase/tests/links-phase3/10_phase3.test.sql
```

Every `NOTICE` must start with `OK:` (32 checks).

Then apply `20261222093000_links_invites_new_accounts_only.sql` and run `20_new_accounts_only.test.sql` (1 check).

Nuclei (`20261222100000_links_phase5_nuclei.sql`): on a fresh database apply `00_stub.sql`, run `alter table profiles add column tier text`, apply the phase 3 and phase 5 migrations, then `30_nuclei.test.sql` (21 checks).

Distribution (`20261223090000_links_phase6_distribution.sql`): on the same database as the nuclei run, apply it, then `40_distribution.test.sql` (40 checks).

معادلة الرتب (`20261224090000`): على قاعدة جديدة بعد الهجرات 3 و5 و6 و7، شغل `50_rank.test.sql` (14 فحص).

سجل النشاط الإعلاني (`20261225090000`): على قاعدة اختبار التوزيع بعد تطبيقها، شغل `60_activity.test.sql` (4 فحوص).
