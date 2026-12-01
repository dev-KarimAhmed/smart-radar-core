import type { RegistrationRole } from '../../utils/registration-helpers';
import { claimPendingReferralOnRegistration } from '@/features/referral/contract';

export async function claimPendingRiderReferralIfNeeded(
  targetRole: RegistrationRole,
  explicitRef?: string
): Promise<void> {
  if (targetRole !== 'rider' && targetRole !== 'driver') return;
  await claimPendingReferralOnRegistration(targetRole, explicitRef);
}
