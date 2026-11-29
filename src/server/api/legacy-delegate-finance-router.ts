import { Router, type RequestHandler } from 'express';
import { addDoc, arrayUnion, collection, doc, getDoc, getDocs, query, updateDoc, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { readBearerToken, readCallerRole, requireRole, verifySupabaseAccessToken } from './supabase-identity';

function generateIntegritySignatureServer(
  delegateId: string,
  count: number,
  referralCode: string,
  homeDistrict?: string,
  currentH3Cell?: string,
) {
  const secretSalt = process.env.DELEGATE_INTEGRITY_SALT || 'SOVEREIGN_RADAR_ROUTER_SECURE_SALT_2026';
  const rawString = `${delegateId}:${count}:${referralCode}:${homeDistrict || ''}:${currentH3Cell || ''}:${secretSalt}`;
  let hash = 0;
  for (let i = 0; i < rawString.length; i += 1) {
    const char = rawString.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash &= hash;
  }
  return `SIG-HEX-${Math.abs(hash).toString(16).toUpperCase()}`;
}

export function createLegacyDelegateFinanceRouter(
  acquireBackendLock: (key: string) => boolean,
  releaseBackendLock: (key: string) => void,
  verifyFirebaseIdToken: (idToken: string) => Promise<string | null>,
  rateLimiter: RequestHandler,
) {
  const router = Router();

  router.post('/clear-delegate-dues', rateLimiter, async (req, res) => {
    const { delegateId, idToken } = req.body || {};
    if (!delegateId) {
      return res.status(400).json({ success: false, error: 'المندوب غير محدد لتسوية المستحقات' });
    }

    let requesterUid: string | null = null;
    let reqRole = '';
    const bearer = readBearerToken(req);
    if (bearer) {
      requesterUid = await verifySupabaseAccessToken(bearer);
      if (requesterUid) {
        reqRole = (await readCallerRole(requesterUid, bearer))?.toLowerCase() || '';
      }
    }
    if (!requesterUid && idToken) {
      requesterUid = await verifyFirebaseIdToken(idToken);
      if (requesterUid) {
        const snap = await getDoc(doc(db, 'users', requesterUid));
        reqRole = String(snap.exists() ? snap.data()?.role : '').toLowerCase();
      }
    }

    if (!requesterUid) {
      return res.status(401).json({ success: false, error: 'المصادقة الأمنية مطلوبة لتسوية المستحقات المالية.' });
    }
    if (requesterUid !== delegateId && reqRole !== 'admin' && reqRole !== 'owner') {
      return res.status(403).json({ success: false, error: 'غير مصرح لك بتنفيذ هذه التسوية المالية.' });
    }

    const lockKey = `clear-dues-${delegateId}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'عملية تسوية وتصفيات مستحقات المندوب قيد المعالجة حالياً.' });
    }

    try {
      const delRef = doc(db, 'delegates', delegateId);
      const delSnap = await getDoc(delRef);
      if (!delSnap.exists()) {
        return res.status(404).json({ success: false, error: 'المندوب غير موجود' });
      }
      const data = delSnap.data();
      const rawDues = data?.pendingDues || 0;
      if (rawDues <= 0) {
        return res.status(400).json({ success: false, error: 'لا توجد مستحقات مالية معلقة لتصفيتها.' });
      }
      const delRate = data?.deletionRate || 0;
      const penaltyAmount = rawDues * (delRate / 100) * 0.4;
      const withdrawableBalance = Math.max(0, rawDues - penaltyAmount);
      const settlementRecord = {
        netSettled: withdrawableBalance,
        rawDues,
        penaltyAmount,
        deletionRate: delRate,
        timestamp: new Date().toISOString(),
        settledBy: requesterUid,
      };
      await updateDoc(delRef, {
        pendingDues: 0,
        lastSettlementDate: new Date().toISOString(),
        settledBalances: arrayUnion(settlementRecord),
      });
      return res.json({ success: true, netSettled: withdrawableBalance });
    } catch (err: any) {
      console.error('[Clear Delegate Dues Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  router.post('/verify-signatures', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }
    const { delegates } = req.body || {};
    if (!Array.isArray(delegates)) {
      return res.status(400).json({ success: false, error: 'تنسيق البيانات غير صالح للتحقق.' });
    }

    const results: Record<string, boolean> = {};
    for (const d of delegates) {
      if (!d?.id) continue;
      if (d.referredCount == null || !d.referralCode || !d.integritySignature) {
        results[d.id] = false;
        continue;
      }
      const expected = generateIntegritySignatureServer(
        d.id,
        d.referredCount,
        d.referralCode,
        d.homeDistrict || d.district || 'وادي السير',
        d.currentH3Cell || '0x892f35ffffffff',
      );
      results[d.id] = d.integritySignature === expected;
    }
    return res.json({ success: true, results });
  });

  router.post('/reconcile-and-sign', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }

    const { delegateId } = req.body || {};
    if (!delegateId) {
      return res.status(400).json({ success: false, error: 'المندوب غير محدد لتأكيد العداد والتحقق' });
    }

    const lockKey = `reconcile-sign-${delegateId}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'عملية التحقق وإغلاق العدادات قيد المزامنة حالياً.' });
    }

    try {
      const delRef = doc(db, 'delegates', delegateId);
      const delSnap = await getDoc(delRef);
      if (!delSnap.exists()) {
        return res.status(404).json({ success: false, error: 'المندوب غير موجود في السجلات السحابية.' });
      }

      const delegateData = delSnap.data();
      const referralCode = delegateData.referralCode || '';
      const homeDistrict = delegateData.homeDistrict || delegateData.district || 'وادي السير';
      const currentH3Cell = delegateData.currentH3Cell || '0x892f35ffffffff';

      const usersSnap = await getDocs(query(collection(db, 'users'), where('role', '==', 'driver')));
      const actualCount = usersSnap.docs.filter((docSnap) => {
        const d = docSnap.data();
        return d.referralCode === referralCode || d.referredByCode === referralCode || d.usedReferralCode === referralCode;
      }).length;
      const finalCount = actualCount > 0 ? actualCount : (delegateData.referredCount || 0);
      const signature = generateIntegritySignatureServer(delegateId, finalCount, referralCode, homeDistrict, currentH3Cell);

      await updateDoc(delRef, { referredCount: finalCount, integritySignature: signature, homeDistrict, currentH3Cell });
      await addDoc(collection(db, 'audit_ledger'), {
        action: 'DELEGATE_INTEGRITY_SIGN_AND_RECONCILE',
        delegateId,
        reconciledCount: finalCount,
        signature,
        actor: authorized.caller.userId,
        timestamp: new Date().toISOString(),
        verified: true,
      });

      return res.json({ success: true, referredCount: finalCount, integritySignature: signature });
    } catch (err: any) {
      console.error('[Reconcile and Sign Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  return router;
}
