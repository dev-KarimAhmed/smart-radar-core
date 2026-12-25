-- ============================================================================
-- Co-Ride Sync Isolated Sector — Hardening Batch 22 (Export-Only Migration #22)
-- Reference: CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17 / OP-CORIDE-0050
-- Purpose:
--   1. Preserve each rider's independent route link & atomic overlap slices on coride_legs.
--   2. Expand coride_jsonb_has_forbidden_pricing_key to block rider price proposals/negotiations.
--   3. Provide deterministic SQL multi-overlap segment fare calculator matching TS sweep-line engine
--      (solo k=1 => 0% discount; overlap k>=2 => captain SxS matrix or optional scalar; 0% commission).
-- Strictly isolated to coride_* objects. Zero mother-system modifications.
-- ============================================================================

begin;

-- 1) Independent rider route-link & atomic overlap breakdown storage on coride_legs
alter table public.coride_legs
  add column if not exists rider_route_link text,
  add column if not exists overlap_segments_json jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'coride_legs_overlap_segments_is_array'
      and conrelid = 'public.coride_legs'::regclass
  ) then
    alter table public.coride_legs
      add constraint coride_legs_overlap_segments_is_array
      check (jsonb_typeof(overlap_segments_json) = 'array');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'coride_legs_rider_route_link_scheme'
      and conrelid = 'public.coride_legs'::regclass
  ) then
    alter table public.coride_legs
      add constraint coride_legs_rider_route_link_scheme
      check (
        rider_route_link is null
        or (char_length(rider_route_link) <= 2048 and rider_route_link ~* '^https?://[^[:space:]]+$')
      );
  end if;
end $$;

-- 2) Harden forbidden client pricing/negotiation JSONB detector (blocks rider bid/price/discount keys)
create or replace function public.coride_jsonb_has_forbidden_pricing_key(
  p_val jsonb,
  p_depth integer default 0
)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_key text;
  v_norm text;
  v_child jsonb;
begin
  if p_depth > 8 then return true; end if;
  if p_val is null then return false; end if;

  if jsonb_typeof(p_val) = 'object' then
    for v_key, v_child in select key, value from jsonb_each(p_val) loop
      v_norm := regexp_replace(lower(v_key), '[_-]', '', 'g');
      if v_key in ('__proto__', 'prototype', 'constructor')
         or v_norm in (
        'discountpercent',
        'optionalsharediscountpercent',
        'platformimposeddiscountpercent',
        'platformimposedpenaltyamount',
        'perkmrate',
        'perminuterate',
        'minimumfare',
        'shorttripmaxmeters',
        'pricingsnapshot',
        'finalfare',
        'platformcommission',
        'commissionpercent',
        'platformfee',
        'disputefee',
        'penaltyamount',
        'userrestrictionflag',
        'shadowbanflag',
        'proposedprice',
        'riderproposedfare',
        'offeredprice',
        'negotiatedprice',
        'counteroffer',
        'bidprice',
        'riderdiscountpercent',
        'requesteddiscountpercent',
        'customdiscount',
        'proto',
        'prototype',
        'constructor'
      ) then
        return true;
      end if;
      if public.coride_jsonb_has_forbidden_pricing_key(v_child, p_depth + 1) then
        return true;
      end if;
    end loop;
  elsif jsonb_typeof(p_val) = 'array' then
    for v_child in select value from jsonb_array_elements(p_val) loop
      if public.coride_jsonb_has_forbidden_pricing_key(v_child, p_depth + 1) then
        return true;
      end if;
    end loop;
  end if;

  return false;
end;
$$;

-- 3) Deterministic SQL multi-overlap atomic segment fare calculator (mirrors TS sweep-line engine)
--    Each JSONB element in p_segments: { distance_meters, duration_seconds, concurrent_riders }
create or replace function public.coride_compute_overlap_segments_fare_minor(
  p_segments jsonb,
  p_per_km_rate numeric,
  p_per_min_rate numeric,
  p_minimum_fare numeric,
  p_minor_units integer default 1000,
  p_shared_matrix jsonb default null,
  p_rider_order integer default 1,
  p_optional_discount numeric default 0
)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_scale integer := case when p_minor_units = 100 then 100 else 1000 end;
  v_per_km_minor bigint := round(greatest(coalesce(p_per_km_rate, 0), 0) * v_scale);
  v_per_min_minor bigint := round(greatest(coalesce(p_per_min_rate, 0), 0) * v_scale);
  v_min_fare_minor bigint := round(greatest(coalesce(p_minimum_fare, 0), 0) * v_scale);
  v_seg jsonb;
  v_dist integer;
  v_dur integer;
  v_k integer;
  v_pct numeric;
  v_bps integer;
  v_seg_base bigint;
  v_seg_final bigint;
  v_solo_dist integer := 0;
  v_shared_dist integer := 0;
  v_base_sum bigint := 0;
  v_final_sum bigint := 0;
  v_count integer := 0;
  v_base_fare_minor bigint;
  v_final_fare_minor bigint;
begin
  if p_segments is null or jsonb_typeof(p_segments) <> 'array' then
    raise exception 'INVALID_OVERLAP_SEGMENTS_ARRAY';
  end if;

  for v_seg in select value from jsonb_array_elements(p_segments) loop
    v_dist := greatest(coalesce((v_seg->>'distance_meters')::integer, 0), 0);
    v_dur := greatest(coalesce((v_seg->>'duration_seconds')::integer, 0), 0);
    v_k := greatest(coalesce((v_seg->>'concurrent_riders')::integer, 1), 1);

    if v_k = 1 then
      v_solo_dist := v_solo_dist + v_dist;
      v_pct := 0;
    else
      v_shared_dist := v_shared_dist + v_dist;
      v_pct := public.coride_resolve_shared_discount_percent(
        p_shared_matrix,
        least(greatest(coalesce(p_rider_order, 1), 1), v_k),
        v_k,
        p_optional_discount,
        v_dist,
        v_dur
      );
    end if;

    v_seg_base := round((v_dist::numeric * v_per_km_minor) / 1000.0)
                + round((v_dur::numeric * v_per_min_minor) / 60.0);
    v_bps := round(least(greatest(coalesce(v_pct, 0), 0), 100) * 100);
    v_seg_final := round((v_seg_base::numeric * (10000 - v_bps)) / 10000.0);

    v_base_sum := v_base_sum + v_seg_base;
    v_final_sum := v_final_sum + v_seg_final;
    v_count := v_count + 1;
  end loop;

  v_base_fare_minor := greatest(v_min_fare_minor, v_base_sum);
  v_final_fare_minor := greatest(v_min_fare_minor, v_final_sum);

  return jsonb_build_object(
    'solo_distance_meters', v_solo_dist,
    'shared_distance_meters', v_shared_dist,
    'segments_count', v_count,
    'base_fare_minor', v_base_fare_minor,
    'final_fare_minor', v_final_fare_minor,
    'discount_savings_minor', greatest(0, v_base_fare_minor - v_final_fare_minor),
    'platform_commission_minor', 0,
    'platform_imposed_discount_percent', 0,
    'rider_price_negotiation_allowed', false
  );
end;
$$;

revoke all on function public.coride_compute_overlap_segments_fare_minor(jsonb, numeric, numeric, numeric, integer, jsonb, integer, numeric) from public;
grant execute on function public.coride_compute_overlap_segments_fare_minor(jsonb, numeric, numeric, numeric, integer, jsonb, integer, numeric) to authenticated, service_role;

commit;
