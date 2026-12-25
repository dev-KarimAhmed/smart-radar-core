-- ============================================================================
-- Co-Ride Sync Staging Verification Harness #11 (BEGIN ... ROLLBACK)
-- Verifies Migration #22: 20261212110000_coride_sync_hardening_b22_overlap_independence.sql
-- Safe for Staging PostgreSQL only; leaves zero persistent rows or mutations.
-- ============================================================================

begin;

do $$
declare
  v_dup_count integer;
  v_matrix jsonb := '{"passengerSeatCapacity":3,"cells":[[0,10,25],[null,10,25],[null,null,25]]}'::jsonb;
  v_r1_res jsonb;
  v_r2_res jsonb;
  v_r3_res jsonb;
begin
  -- 1. Zero duplicate coride_* function overloads in pg_proc
  select count(*) into v_dup_count
  from (
    select p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'coride_%'
    group by p.proname
    having count(*) > 1
  ) dup;
  if v_dup_count <> 0 then
    raise exception 'VERIFY_B22_FAILED: Found % duplicated coride_* overloads', v_dup_count;
  end if;

  -- 2. Rider price proposal / negotiation / custom discount keys MUST be rejected
  if not public.coride_jsonb_has_forbidden_pricing_key('{"proposedPrice": 2.5}'::jsonb) then
    raise exception 'VERIFY_B22_FAILED: proposedPrice not rejected';
  end if;
  if not public.coride_jsonb_has_forbidden_pricing_key('{"nested": {"negotiated_price": 1.8}}'::jsonb) then
    raise exception 'VERIFY_B22_FAILED: negotiated_price not rejected';
  end if;
  if not public.coride_jsonb_has_forbidden_pricing_key('{"riderDiscountPercent": 20}'::jsonb) then
    raise exception 'VERIFY_B22_FAILED: riderDiscountPercent not rejected';
  end if;

  -- 3. Canonical 3-rider corridor overlap test (P1->P5, P1->P3, P2->P4; 1000m per hop, 0.500 JOD/km, 0/min, min 0.500)
  -- R1 [P1->P5]: [P1..P2] k=2 (10%), [P2..P3] k=3 (25%), [P3..P4] k=2 (10%), [P4..P5] k=1 solo (0%)
  -- Base = 4 * 500 = 2000 fils; Final = 450 + 375 + 450 + 500 = 1775 fils
  v_r1_res := public.coride_compute_overlap_segments_fare_minor(
    '[
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 2},
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 3},
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 2},
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 1}
    ]'::jsonb,
    0.5, 0, 0.5, 1000, v_matrix, 1, 0
  );
  if (v_r1_res->>'base_fare_minor')::bigint <> 2000
     or (v_r1_res->>'final_fare_minor')::bigint <> 1775
     or (v_r1_res->>'solo_distance_meters')::integer <> 1000
     or (v_r1_res->>'shared_distance_meters')::integer <> 3000
     or (v_r1_res->>'platform_commission_minor')::integer <> 0 then
    raise exception 'VERIFY_B22_FAILED: Unexpected R1 overlap settlement: %', v_r1_res;
  end if;

  -- R2 [P1->P3]: [P1..P2] k=2 (10%), [P2..P3] k=3 (25%) => Base 1000, Final 450 + 375 = 825 fils
  v_r2_res := public.coride_compute_overlap_segments_fare_minor(
    '[
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 2},
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 3}
    ]'::jsonb,
    0.5, 0, 0.5, 1000, v_matrix, 2, 0
  );
  if (v_r2_res->>'base_fare_minor')::bigint <> 1000 or (v_r2_res->>'final_fare_minor')::bigint <> 825 then
    raise exception 'VERIFY_B22_FAILED: Unexpected R2 overlap settlement: %', v_r2_res;
  end if;

  -- R3 [P2->P4]: [P2..P3] k=3 (25%), [P3..P4] k=2 (effective order min(3,2)=2 => 10%) => Base 1000, Final 375 + 450 = 825 fils
  v_r3_res := public.coride_compute_overlap_segments_fare_minor(
    '[
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 3},
      {"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 2}
    ]'::jsonb,
    0.5, 0, 0.5, 1000, v_matrix, 3, 0
  );
  if (v_r3_res->>'base_fare_minor')::bigint <> 1000 or (v_r3_res->>'final_fare_minor')::bigint <> 825 then
    raise exception 'VERIFY_B22_FAILED: Unexpected R3 overlap settlement: %', v_r3_res;
  end if;

  -- Minimum fare floor protection (single 1000m slice at 25% => 375 < 500 => floor 500 fils)
  v_r3_res := public.coride_compute_overlap_segments_fare_minor(
    '[{"distance_meters": 1000, "duration_seconds": 0, "concurrent_riders": 3}]'::jsonb,
    0.5, 0, 0.5, 1000, v_matrix, 3, 0
  );
  if (v_r3_res->>'final_fare_minor')::bigint <> 500 then
    raise exception 'VERIFY_B22_FAILED: Minimum fare floor failed on R3: %', v_r3_res;
  end if;

  raise notice 'VERIFY_B22_OK: All b22 independent-route overlap & captain-only pricing assertions passed.';
end $$;

rollback;
