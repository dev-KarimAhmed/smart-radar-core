export interface LinksAdminPolicy {
  tier: string;
  can_found_nucleus: boolean;
  can_join_nucleus: boolean | null;
  nucleus_min_members: number | null;
  nucleus_max_members: number | null;
  publish_quota: number | null;
  participation_quota: number | null;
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
  }[];
  nuclei: { id: string; name: string; status: string; founder: string; serial_id: string | null; members: number }[];
  audit: { event_type: string; created_at: string; payload: unknown }[];
}

export type LinksAdminSend = (body: Record<string, unknown>) => Promise<boolean>;
