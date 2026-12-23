export interface LinksAdminPolicy {
  tier: string;
  can_found_nucleus: boolean;
  can_join_nucleus: boolean | null;
  nucleus_min_members: number | null;
  nucleus_max_members: number | null;
  publish_quota: number | null;
  participation_quota: number | null;
  promote_score?: number | null;
  demote_score?: number | null;
}

export interface LinksAdminState {
  success: boolean;
  error?: string;
  enabled: boolean;
  config: {
    quota_period_days: number | null;
    user_daily_cap: number | null;
    user_hourly_cap: number | null;
    dedupe_window_hours: number | null;
    rank_period_days?: number | null;
    rank_min_reviews?: number | null;
    rank_min_opportunities?: number | null;
    rank_favorites_target?: number | null;
    rank_positive_min?: number | null;
    rank_negative_max?: number | null;
    rank_shield_days?: number | null;
  };
  policies: LinksAdminPolicy[];
  campaigns: {
    id: string;
    title: string;
    body: string;
    link_url: string | null;
    status: string;
    ends_at: string;
    governorate_id: number | null;
    district_id: number | null;
    max_deliveries: number | null;
    publisher: string;
    serial_id: string | null;
    sent: number;
    viewed: number;
    clicked: number | null;
  }[];
  nuclei: { id: string; name: string; status: string; founder: string; serial_id: string | null; members: number }[];
  audit: { event_type: string; created_at: string; payload: unknown }[];
  rank: {
    reviews: {
      id: string; current_tier: string; proposed_tier: string; reason: 'PROMOTION' | 'DEMOTION';
      metrics: { up: number; down: number } | null; full_name: string; serial_id: string | null;
    }[];
    screenings: Record<string, { verdict: string; notes: string }>;
  } | null;
}

export type LinksAdminSend = (body: Record<string, unknown>) => Promise<boolean>;
