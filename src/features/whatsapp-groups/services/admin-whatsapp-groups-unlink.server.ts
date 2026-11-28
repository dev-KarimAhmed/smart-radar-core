import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { encodeNotificationPayload } from '@/shared/utils/notification-i18n';
import { WHATSAPP_GROUP_UUID_REGEX } from '../constants';
import {
  ADMIN_NO_STORE_HEADERS,
  type AdminWhatsAppGroupsDbClient,
  isMissingWhatsAppGroupTableError,
} from './admin-whatsapp-groups-validation.server';

interface UnlinkRpcPayload {
  success?: unknown;
  status?: unknown;
  group_id?: unknown;
  group_code?: unknown;
  group_name?: unknown;
  leader_captain_id?: unknown;
  owner_unlinked_at?: unknown;
  released_members_count?: unknown;
}

function isMissingRpcError(error: unknown): boolean {
  if (isMissingWhatsAppGroupTableError(error)) return true;
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; message?: unknown };
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return code === 'PGRST202' || code === '42883' || msg.includes('admin_unlink_whatsapp_group_owner');
}

function unlinkError(error: string, status: number, errorCode: string) {
  return NextResponse.json({ success: false, error, errorCode }, { status, headers: ADMIN_NO_STORE_HEADERS });
}

export function buildOwnerUnlinkNotification(
  groupName: string,
  groupCode: string,
): { title: string; description: string } {
  const safeName = (groupName || groupCode || 'WhatsApp Group').trim();
  const safeCode = (groupCode || '').trim();
  const codePart = safeCode ? ` (${safeCode})` : '';
  return encodeNotificationPayload(
    'إشعار فك ارتباط الرابط المميز',
    `تم فك ارتباط الرابط المميز لمجموعة «${safeName}»${codePart} من قِبل شبكة بينكم. أصبح جميع الأعضاء المسجلين عليه مستقلين بالكامل، ويبقى حسابك كابتناً معلناً بكامل حقوقك ومزاياك وسجلاتك السابقة.`,
    'Special Group Link Unlinked',
    `Your special link for group "${safeName}"${codePart} has been unlinked by Bynkcom. All enrolled members are now independent while your captain account, rights, and prior records remain intact.`,
  );
}

export async function handleUnlinkAdminWhatsAppGroupOwner(
  db: AdminWhatsAppGroupsDbClient,
  admin: { id?: string | null } | null,
  body: Record<string, unknown>,
) {
  const id = String(body.id || '').trim();
  if (!WHATSAPP_GROUP_UUID_REGEX.test(id)) {
    return unlinkError('Valid group id UUID is required', 400, 'INVALID_GROUP_ID');
  }

  const { data: rpcRaw, error: unlinkRpcErr } = await db.rpc('admin_unlink_whatsapp_group_owner', {
    p_group_id: id,
  });

  if (unlinkRpcErr) {
    if (isMissingRpcError(unlinkRpcErr)) {
      return unlinkError('WhatsApp group unlink migration is not applied yet', 503, 'SCHEMA_NOT_READY');
    }
    throw unlinkRpcErr;
  }

  const payload = (rpcRaw && typeof rpcRaw === 'object' ? rpcRaw : {}) as UnlinkRpcPayload;
  const rpcStatus = String(payload.status || '').trim().toUpperCase();

  if (rpcStatus === 'GROUP_NOT_FOUND') {
    return unlinkError('Group link not found', 404, 'GROUP_NOT_FOUND');
  }
  if (rpcStatus === 'ALREADY_UNLINKED') {
    return unlinkError('Group link owner is already unlinked', 409, 'ALREADY_UNLINKED');
  }
  if (payload.success !== true || rpcStatus !== 'UNLINKED') {
    return unlinkError('Failed to unlink group owner', 500, 'UNLINK_FAILED');
  }

  const groupId = typeof payload.group_id === 'string' ? payload.group_id : id;
  const groupCode = typeof payload.group_code === 'string' ? payload.group_code : '';
  const groupName = typeof payload.group_name === 'string' ? payload.group_name : '';
  const leaderCaptainId = typeof payload.leader_captain_id === 'string' ? payload.leader_captain_id : '';
  const ownerUnlinkedAt = typeof payload.owner_unlinked_at === 'string' ? payload.owner_unlinked_at : new Date().toISOString();
  const releasedMembersCount = Math.max(0, Number(payload.released_members_count) || 0);

  let notificationDispatched = false;
  if (leaderCaptainId && WHATSAPP_GROUP_UUID_REGEX.test(leaderCaptainId)) {
    try {
      const encoded = buildOwnerUnlinkNotification(groupName, groupCode);
      const { error: notifErr } = await db.from('user_notifications').insert({
        id: crypto.randomUUID(),
        user_id: leaderCaptainId,
        title: encoded.title,
        description: encoded.description,
        type: 'admin_message',
        is_read: false,
        created_at: new Date().toISOString(),
      });
      if (!notifErr) {
        notificationDispatched = true;
      } else {
        console.warn('[Admin WhatsApp Groups API] owner_unlink_notification_warning:', notifErr.code || 'UNKNOWN');
      }
    } catch (_err: unknown) {
      notificationDispatched = false;
    }
  }

  console.info('[Admin WhatsApp Groups API] owner_unlinked:', {
    adminId: admin?.id ?? 'unknown',
    groupId,
    releasedMembersCount,
    notificationDispatched,
  });

  return NextResponse.json(
    {
      success: true,
      unlinked: true,
      groupId,
      groupCode,
      groupName,
      ownerUnlinkedAt,
      releasedMembersCount,
      notificationDispatched,
    },
    { headers: ADMIN_NO_STORE_HEADERS },
  );
}
