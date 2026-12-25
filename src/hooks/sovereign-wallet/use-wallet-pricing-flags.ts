import { useState, useEffect } from 'react';
import type { User } from '@/core/types';
import { supabase } from '@/lib/supabase-client';
import {
  parseHourlyRatesMatrix,
  resolvePricingCountryId,
  resolveRadarHourPrice,
} from '@/shared/services/captain-minutes';
import { isUuid } from './wallet-types';

export function useRadarHourPrice(user: User | null): number {
  const [radarHourPrice, setRadarHourPrice] = useState(1);

  useEffect(() => {
    let active = true;
    async function resolveHourlyRate() {
      try {
        // The saved profile is what the admin sees; sign-up data can be older or missing.
        const { data: profile } = isUuid(user?.uid || '')
          ? await supabase
              .from('profiles')
              .select('country_id, governorate_id, district_id')
              .eq('id', user!.uid)
              .maybeSingle()
          : { data: null };
        const countryId = profile?.country_id ?? user?.countryId;

        const [{ data: country }, { data: flagRow }] = await Promise.all([
          supabase
            .from('countries')
            .select('radar_hour_price')
            .eq('id', resolvePricingCountryId(countryId, user?.phone))
            .maybeSingle(),
          supabase.from('app_flags').select('note').eq('flag', 'hourly_rates_matrix').maybeSingle(),
        ]);

        const price = resolveRadarHourPrice({
          countryId,
          phone: user?.phone,
          governorateId: profile ? profile.governorate_id : user?.governorate,
          districtId: profile ? profile.district_id : user?.district,
          countryPrice: country?.radar_hour_price,
          matrix: parseHourlyRatesMatrix(flagRow?.note),
        });

        if (active) setRadarHourPrice(price);
      } catch {
        if (active) setRadarHourPrice(1);
      }
    }

    void resolveHourlyRate();
    return () => {
      active = false;
    };
  }, [user?.uid, user?.phone, user?.countryId, user?.district, user?.governorate]);

  return radarHourPrice;
}

export function useSelfTopupFlag(): boolean {
  const [selfTopupEnabled, setSelfTopupEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    void supabase
      .from('app_flags')
      .select('enabled')
      .eq('flag', 'captain_self_topup')
      .maybeSingle()
      .then(({ data }) => {
        if (active) setSelfTopupEnabled(Boolean(data?.enabled));
      });
    return () => {
      active = false;
    };
  }, []);

  return selfTopupEnabled;
}
