/**
 * Isolated Link & Advertising Growth Sector — Phase 0 Constants & Governance Registry.
 * Strictly isolated from legacy referral (captain_rider_referrals), operational favorites,
 * rides/radar, and WhatsApp Groups (?wg= / whatsapp_group_*).
 */

export const LINK_GROWTH_FEATURE_FLAG_ENV = 'NEXT_PUBLIC_LINK_GROWTH_ENABLED' as const;

export function isLinkGrowthSectorEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): boolean {
  return String(env[LINK_GROWTH_FEATURE_FLAG_ENV] || '').trim().toLowerCase() === 'true';
}

/**
 * Dedicated isolated database table contract for the Link & Growth Sector (lg_* prefix).
 * Zero shared ownership with ride_requests, rider_favorite_captains, captain_favorite_riders,
 * captain_rider_referrals, or whatsapp_group_* tables.
 */
export const LG_TABLES = {
  LINKS: 'lg_links',
  PENDING_ATTRIBUTIONS: 'lg_pending_attributions',
  REFERRAL_EDGES: 'lg_referral_edges',
  STRUCTURAL_CIRCLES: 'lg_structural_circles',
  AD_AUDIENCES: 'lg_ad_audiences',
  POLICY_CONFIG: 'lg_policy_config',
  AUDIT_LOG: 'lg_audit_log',
} as const;

/**
 * Protocol 55 (Article 8) — Deferred Governance Policy Keys (Ad Nucleus permanently eliminated).
 * Stored as deferred keys inside lg_policy_config with ZERO hardcoded business numbers in code.
 */
export const LG_DEFERRED_POLICY_KEYS = [
  'invitation_validity',
  'spread_circle_scope',
  'ad_audience_consent',
  'rank_weights_and_shield',
  'publish_vs_share_quotas',
  'geographic_scope_bounds',
  'campaign_scheduling_priority',
  'exposure_frequency_cap',
  'delivery_and_view_measurement',
  'share_rewards_economics',
] as const;

export type LgDeferredPolicyKey = (typeof LG_DEFERRED_POLICY_KEYS)[number];

/**
 * Canonical Legal & Operational Disclosures for the Link & Advertising Spread Sector.
 * Single Source of Truth (Article 100) — consumed via @/features/link-growth/contract only.
 */
export const AD_SPREAD_LEGAL_DISCLOSURES = {
  ar: {
    riderTermScope:
      'تُستخدم كلمة «راكب» وصفاً عملياً مؤقتاً بدلاً من «مستخدم» عند الاستفادة الفعلية من خدمة يقدمها كابتن معلن، دون أن يمنح ذلك صفة قانونية تجاه الشبكة.',
    temporaryAdSpace:
      'كما تُعد المساحة الإعلانية مساحة عرض مؤقتة لا تمنح ملكية دائمة،',
    temporaryAdSpaceStandalone:
      'تُعد المساحة الإعلانية مساحة عرض مؤقتة لا تمنح ملكية دائمة.',
    indicativeMarketIndicators:
      'وتكون مؤشرات السوق مجرد أرقام إرشادية عامة لا تُلزم أحداً.',
    indicativeMarketIndicatorsStandalone:
      'مؤشرات السوق مجرد أرقام إرشادية عامة لا تُلزم أحداً.',
    fullStatement:
      'تُستخدم كلمة «راكب» وصفاً عملياً مؤقتاً بدلاً من «مستخدم» عند الاستفادة الفعلية من خدمة يقدمها كابتن معلن، دون أن يمنح ذلك صفة قانونية تجاه الشبكة. كما تُعد المساحة الإعلانية مساحة عرض مؤقتة لا تمنح ملكية دائمة، وتكون مؤشرات السوق مجرد أرقام إرشادية عامة لا تُلزم أحداً.',
  },
  en: {
    riderTermScope:
      'The term "Rider" is used as a temporary practical description instead of "User" during actual use of a service offered by an advertising captain, without conferring any legal status toward the network.',
    temporaryAdSpace:
      'Advertising space is a temporary display space that confers no permanent ownership,',
    temporaryAdSpaceStandalone:
      'Advertising space is a temporary display space that confers no permanent ownership.',
    indicativeMarketIndicators:
      'and market indicators are general indicative figures binding on no one.',
    indicativeMarketIndicatorsStandalone:
      'Market indicators are general indicative figures binding on no one.',
    fullStatement:
      'The term "Rider" is used as a temporary practical description instead of "User" during actual use of a service offered by an advertising captain, without conferring any legal status toward the network. Advertising space is a temporary display space that confers no permanent ownership, and market indicators are general indicative figures binding on no one.',
  },
} as const;

