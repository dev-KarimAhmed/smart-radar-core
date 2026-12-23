import { normalizeCampaignStatus } from './ad-campaigns-validator';
import { resolveDualCampaignFields } from './ad-campaigns-dual-adapter.server';

export interface SovereignAdDto {
  id: string;
  serial_id?: string;
  ownerId?: string | null;
  status: string;
  title: string;
  description: string;
  posterUrl: string;
  content: {
    title: string;
    description: string;
    posterUrl: string;
  };
  action: {
    buttonText: string;
    actionUrl: string;
  };
  phone?: string;
  whatsapp?: string;
  geoLoc?: string;
  targetDistrict: string;
  targetGovernorate: string;
  currentImpressions: number;
  targetImpressions: number;
  clicksCount: number;
  swipesCount: number;
  role: string;
  forDriver: boolean;
  endDate?: string;
  createdAt: string;
  isPremiumRetentionPaid: boolean;
  adType: string;
  isSovereignStopped: boolean;
  rejectionReason?: string;
  packageId?: string;
}

export function mapDbCampaignToDto(row: Record<string, any>): SovereignAdDto {
  const dual = resolveDualCampaignFields(row as Record<string, unknown>);
  const title = String(row.title ?? '');
  const description = String(row.description ?? '');
  const posterUrl = dual.posterUrl;
  const status = normalizeCampaignStatus(row.status);
  const displayStatus =
    status === 'ACTIVE'
      ? 'active'
      : status === 'PAUSED'
      ? 'paused'
      : status === 'FROZEN'
      ? 'frozen'
      : status === 'ARCHIVED'
      ? 'archived'
      : status;

  return {
    id: String(row.id),
    serial_id: row.serial_id ? String(row.serial_id) : undefined,
    ownerId: dual.ownerId,
    status: displayStatus,
    title,
    description,
    posterUrl,
    content: { title, description, posterUrl },
    action: {
      buttonText: String(row.button_text ?? 'عرض التفاصيل'),
      actionUrl: String(row.action_url ?? ''),
    },
    phone: dual.phone,
    whatsapp: dual.whatsapp,
    geoLoc: dual.geoLoc,
    targetDistrict: String(row.target_district ?? 'كل الألوية'),
    targetGovernorate: String(row.target_governorate ?? 'عمّان'),
    currentImpressions: dual.currentImpressions,
    targetImpressions: dual.targetImpressions,
    clicksCount: Number(row.clicks_count ?? 0),
    swipesCount: Number(row.swipes_count ?? 0),
    role: String(row.target_role ?? (row.for_driver ? 'driver' : 'all')),
    forDriver: Boolean(row.for_driver),
    endDate: row.end_date ? String(row.end_date) : undefined,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    isPremiumRetentionPaid: dual.isPremiumRetentionPaid,
    adType: String(row.ad_type ?? 'SOVEREIGN_NATIVE'),
    isSovereignStopped: Boolean(row.is_sovereign_stopped),
    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : undefined,
    packageId: row.package_id ? String(row.package_id) : undefined,
  };
}
