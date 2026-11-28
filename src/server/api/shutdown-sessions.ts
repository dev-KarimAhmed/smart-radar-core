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
    const { data, error } = await adminClient.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });

    if (error || !data?.users?.length) {
      return 0;
    }

    const activeUsers = data.users.filter((u) => Boolean(u.user_metadata?.active_device_id));
    if (!activeUsers.length) {
      return 0;
    }

    await Promise.allSettled(
      activeUsers.map((user) =>
        clearActiveSession({
          adminClient,
          userId: user.id,
        })
      )
    );

    return activeUsers.length;
  };

  const timeout = new Promise<number>((resolve) =>
    setTimeout(() => resolve(0), SHUTDOWN_TIMEOUT_MS)
  );

  return Promise.race([task(), timeout]);
}
