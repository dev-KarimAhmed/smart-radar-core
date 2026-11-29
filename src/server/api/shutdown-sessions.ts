import { getServerSupabaseAdmin } from '@/shared/server/api-auth-guard';
import { clearActiveSession } from '@/app/api/auth/login/login-session-guard';

const SHUTDOWN_TIMEOUT_MS = 3000;

/**
 * Clears all active single-device session locks when the server receives Ctrl+C (SIGINT/SIGTERM)
 * so local dev accounts are logged out cleanly and not left locked as "account_in_use".
 */
export async function clearAllActiveSessionsOnShutdown(): Promise<number> {
  const adminClient = getServerSupabaseAdmin();

  const task = async (): Promise<number> => {
    const { data: profiles, error } = await adminClient
      .from('profiles')
      .select('id')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error || !profiles?.length) {
      return 0;
    }

    let cleared = 0;
    await Promise.allSettled(
      profiles.map(async (row) => {
        const userId = String(row.id);
        const { data: authUser } = await adminClient.auth.admin.getUserById(userId);
        if (authUser?.user?.user_metadata?.active_device_id) {
          await clearActiveSession({ adminClient, userId });
          cleared += 1;
        }
      })
    );

    return cleared;
  };

  const timeout = new Promise<number>((resolve) =>
    setTimeout(() => resolve(0), SHUTDOWN_TIMEOUT_MS)
  );

  return Promise.race([task(), timeout]);
}
