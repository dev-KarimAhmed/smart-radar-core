import crypto from 'crypto';
import { Router, type RequestHandler } from 'express';
import { addDoc, collection, doc, getDoc, getDocs, limit, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { requireRole } from './supabase-identity';
import { createLegacyDelegateFinanceRouter } from './legacy-delegate-finance-router';

export function createLegacyDelegateRouter(
  port: number,
  acquireBackendLock: (key: string) => boolean,
  releaseBackendLock: (key: string) => void,
  verifyFirebaseIdToken: (idToken: string) => Promise<string | null>,
  rateLimiter: RequestHandler,
) {
  const router = Router();
  router.use(createLegacyDelegateFinanceRouter(acquireBackendLock, releaseBackendLock, verifyFirebaseIdToken, rateLimiter));

  router.post('/generate-magic-link', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }
    const { delegateId, delegateName, expiryHours } = req.body || {};
    if (!delegateId || !delegateName) {
      return res.status(400).json({ success: false, error: 'المعطيات غير مكتملة لتوليد الرابط السحري' });
    }
    try {
      const hours = Number(expiryHours) || 24;
      const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString();
      const token = crypto.randomBytes(16).toString('hex');
      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host || `localhost:${port}`;
      const magicLinkUrl = `${protocol}://${host}/#magic-login?token=${token}`;
      const newLink = {
        delegateId,
        delegateName,
        token,
        expiresAt,
        expiryHours: hours,
        status: 'active',
        url: magicLinkUrl,
        issuedByUserId: authorized.caller.userId,
        issuedByRole: authorized.caller.role,
        issuedAt: new Date().toISOString(),
      };
      await addDoc(collection(db, 'delegate_links'), newLink);
      return res.json({ success: true, link: newLink });
    } catch (err: any) {
      console.error('[Generate Magic Link Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    }
  });

  router.post('/verify-magic-link', rateLimiter, async (req, res) => {
    const { token } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ success: false, error: 'رمز الدخول غير متوفر للتحقق' });
    }
    try {
      const qSnap = await getDocs(
        query(collection(db, 'delegate_links'), where('token', '==', token), where('status', '==', 'active'), limit(1)),
      );
      if (qSnap.empty) {
        return res.status(404).json({ success: false, error: 'رمز الدخول السحري غير صالح أو تم استهلاكه مسبقاً.' });
      }
      const linkDoc = qSnap.docs[0];
      const linkData = linkDoc.data();
      const serverNow = new Date();
      if (new Date(linkData.expiresAt) < serverNow) {
        await updateDoc(doc(db, 'delegate_links', linkDoc.id), { status: 'expired' });
        return res.status(410).json({ success: false, error: 'انتهت صلاحية الرابط السحري.' });
      }
      await updateDoc(doc(db, 'delegate_links', linkDoc.id), { status: 'used' });
      const delegateSnap = await getDoc(doc(db, 'delegates', linkData.delegateId));
      const delegateProfile = delegateSnap.exists() ? { id: delegateSnap.id, ...delegateSnap.data() } : null;
      return res.json({
        success: true,
        delegateId: linkData.delegateId,
        delegateName: linkData.delegateName,
        expiresAt: linkData.expiresAt,
        serverTime: serverNow.toISOString(),
        delegateProfile,
      });
    } catch (err: any) {
      console.error('[Verify Magic Link Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    }
  });

  router.post('/delegate-task-transition', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER', 'DELEGATE']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }

    const { taskId, targetStatus } = req.body || {};
    if (!taskId || !targetStatus) {
      return res.status(400).json({ success: false, error: 'المعطيات غير مكتملة لتحديث حالة المهمة.' });
    }

    const actorUid = authorized.caller.userId;
    const actorRole = authorized.caller.role.toLowerCase();
    const lockKey = `task-transition-${taskId}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'هناك عملية تحديث نشطة لهذه المهمة حالياً.' });
    }

    try {
      const taskRef = doc(db, 'delegate_tasks', taskId);
      const taskSnap = await getDoc(taskRef);
      if (!taskSnap.exists()) {
        return res.status(404).json({ success: false, error: 'المهمة المطلوبة غير موجودة في السجلات.' });
      }
      const taskData = taskSnap.data();
      const currentStatus = taskData.status || 'pending';
      const isAdmin = actorRole === 'admin' || actorRole === 'owner';

      if (!isAdmin && taskData.delegateId !== actorUid) {
        return res.status(403).json({ success: false, error: 'غير مصرح لك بتعديل هذه المهمة.' });
      }
      if (currentStatus === 'closed') {
        return res.status(400).json({ success: false, error: 'المهمة مغلقة نهائياً.' });
      }
      if (targetStatus === 'acknowledged' && currentStatus !== 'pending') {
        return res.status(400).json({ success: false, error: 'حالة المهمة غير صالحة للتفعيل.' });
      }
      if (targetStatus === 'completed' && currentStatus !== 'acknowledged') {
        return res.status(400).json({ success: false, error: 'حالة المهمة غير صالحة للإكمال.' });
      }
      if (targetStatus === 'closed' && !isAdmin) {
        return res.status(403).json({ success: false, error: 'إغلاق المهام متاح للمشرفين والمالك فقط.' });
      }
      if (!['acknowledged', 'completed', 'closed'].includes(targetStatus)) {
        return res.status(400).json({ success: false, error: 'حالة غير معروفة للمهمة.' });
      }

      await updateDoc(taskRef, { status: targetStatus });
      const integrityHash = `TXN-TASK-${String(taskId).slice(0, 6)}-${String(targetStatus).toUpperCase()}-${Date.now()}`;
      return res.json({ success: true, newStatus: targetStatus, integrityHash });
    } catch (err: any) {
      console.error('[Task Transition Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  return router;
}
