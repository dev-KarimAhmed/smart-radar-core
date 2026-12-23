// Reward calculation for admin WhatsApp group links: credit minutes consumed while "Available"
// by the captains who joined through a link, multiplied by an hourly rate.

export interface GroupLinkRewardCurrency {
  currencyAr: string;
  currencyEn: string;
}

export interface GroupLinkRewardRow extends GroupLinkRewardCurrency {
  groupId: string;
  /** Credit minutes consumed by referred captains (leader excluded) since they joined, until the link was disabled. */
  consumedMinutes: number;
  /** The part of consumedMinutes recorded in the current UTC month. */
  monthMinutes?: number;
  /** The part of consumedMinutes recorded during a captain's free month: shown, never rewarded. */
  freeMinutes?: number;
  /** Number of referred captains that consumed at least one minute. */
  contributingCaptains: number;
  /** Zone default per hour (district -> governorate -> country radar_hour_price). */
  defaultHourRate: number;
  /** Custom per-link rate, or null when the zone default applies. */
  customHourRate: number | null;
}

export interface GroupLinkCaptainDefault extends GroupLinkRewardCurrency {
  hourRate: number;
}

export interface GroupLinkRewardsResponse {
  success: boolean;
  schemaReady: boolean;
  groups: Record<string, GroupLinkRewardRow>;
  captainDefaults: Record<string, GroupLinkCaptainDefault>;
  error?: string;
  errorCode?: string;
}

export interface SetGroupLinkRewardRatePayload {
  id: string;
  /** null resets the link to the zone default. */
  hourRate: number | null;
}

export interface ZoneHourRateTables {
  districts: Map<number, number>;
  governorates: Map<number, { rate: number | null; countryId: number | null }>;
  countries: Map<number, { rate: number | null; currencyAr: string; currencyEn: string }>;
}

export interface ZoneProfileRef {
  district_id?: number | null;
  governorate_id?: number | null;
  country_id?: number | null;
}

/** What a captain sees in "My group log" for a link the admin created for them. Intentionally has no rate/price fields. */
export interface MyGroupLinkItem {
  id: string;
  groupName: string;
  groupCode: string;
  status: 'ACTIVE' | 'INACTIVE';
  governorateName: string;
  districtName: string;
  captainsCount: number;
  ridersCount: number;
  activeCaptainsCount: number;
  activeRidersCount: number;
  totalJoinedCount: number;
  qualifiedTripsCount: number;
  consumedMinutes: number;
  contributingCaptains: number;
  createdAt: string;
  /** The captain unlinked themself: no new joins, existing members still count. */
  selfUnlinked: boolean;
}

export interface MyGroupLinksResponse {
  success: boolean;
  links: MyGroupLinkItem[];
  error?: string;
}
