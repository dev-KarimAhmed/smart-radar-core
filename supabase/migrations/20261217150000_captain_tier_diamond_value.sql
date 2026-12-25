-- The client's rank and group migrations compare captain_tier with 'DIAMOND'. The value has to
-- be committed before any of them runs, so it lives alone in this file.
-- (20261115233000 adds it too, but that file never reached the live database.)
ALTER TYPE public.captain_tier ADD VALUE IF NOT EXISTS 'DIAMOND';
