import { Router, type RequestHandler } from 'express';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { requireRole } from './supabase-identity';

export function createLegacyOpsRouter(
  acquireBackendLock: (key: string) => boolean,
  releaseBackendLock: (key: string) => void,
  rateLimiter: RequestHandler,
) {
  const router = Router();

  router.post('/revive-driver', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }

    const { driverUid } = req.body || {};
    if (!driverUid) {
      return res.status(400).json({ success: false, error: 'السائق المطلوب غير محدد' });
    }

    const lockKey = `revive-${driverUid}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'عملية قيد المعالجة والمزامنة سحابياً بالفعل لهذا السائق.' });
    }

    try {
      const driverRef = doc(db, 'users', driverUid);
      const driverSnap = await getDoc(driverRef);
      if (!driverSnap.exists()) {
        return res.status(404).json({ success: false, error: 'السائق غير موجود' });
      }

      const approveToken = `REVIVE-SECURE-${Date.now()}-${Math.random().toString(36).slice(2, 11).toUpperCase()}`;
      await updateDoc(driverRef, {
        isBanned: false,
        immunityScore: 100.0,
        paidHoursRemaining: 12,
        status: 'idle',
        banReason: null,
        reviveSovereignToken: approveToken,
      });

      return res.json({
        success: true,
        hoursGranted: 12,
        message: 'تمت مصادقة وتوقيع شحنة الإحياء سحابياً بسلام',
      });
    } catch (err: any) {
      console.error('[Revive Driver Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  router.post('/redeem-voucher', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }

    const { driverUid, voucherCode } = req.body || {};
    if (!driverUid || !voucherCode) {
      return res.status(400).json({ success: false, error: 'المعطيات غير مكتملة لشحن الساعات' });
    }

    const lockKey = `redeem-${driverUid}-${voucherCode}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'هناك عملية شحن وتفتيت تذاكر نشطة لهذا الكابتن حالياً.' });
    }

    try {
      const configuredVouchers = (process.env.ADMIN_SIMULATOR_VOUCHERS || 'RADAR-100H-JORDAN,RADAR-100H-AMMAN,RADAR-100H-SOVEREIGN')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);

      if (!String(voucherCode).startsWith('RADAR-100H-') || !configuredVouchers.includes(String(voucherCode))) {
        return res.status(400).json({ success: false, error: 'كود التذكرة غير مطابق أو غير معتمد.' });
      }

      const driverRef = doc(db, 'users', driverUid);
      const driverSnap = await getDoc(driverRef);
      if (!driverSnap.exists()) {
        return res.status(404).json({ success: false, error: 'السائق غير موجود' });
      }

      const driverData = driverSnap.data();
      const currentHours = driverData.paidHoursRemaining ?? (driverData.subscriptionHours ?? 0);
      const newHours = currentHours + 100;

      await updateDoc(driverRef, {
        paidHoursRemaining: newHours,
        subscriptionHours: newHours,
      });

      return res.json({ success: true, hoursAdded: 100, newHours });
    } catch (err: any) {
      console.error('[Redeem Voucher Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  router.post('/commute-driver', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }

    const { driverUid, targetDistrict } = req.body || {};
    if (!driverUid || !targetDistrict) {
      return res.status(400).json({ success: false, error: 'المعطيات غير مكتملة للارتحال الجغرافي' });
    }

    const lockKey = `commute-${driverUid}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'عملية الارتحال الجغرافي قيد المعالجة والتنفيذ حالياً.' });
    }

    try {
      const driverRef = doc(db, 'users', driverUid);
      const driverSnap = await getDoc(driverRef);
      if (!driverSnap.exists()) {
        return res.status(404).json({ success: false, error: 'السائق غير موجود' });
      }

      await updateDoc(driverRef, {
        currentDistrict: targetDistrict,
        lastCommuteUpdate: new Date().toISOString(),
      });

      return res.json({ success: true, message: 'تم الارتحال الجغرافي بنجاح' });
    } catch (err: any) {
      console.error('[Commute Driver Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  router.post('/kill-switch', rateLimiter, async (req, res) => {
    const authorized = await requireRole(req, ['ADMIN', 'OWNER']);
    if (!authorized.ok) {
      return res.status(authorized.status).json({ success: false, error: authorized.error });
    }

    const { driverUid } = req.body || {};
    if (!driverUid) {
      return res.status(400).json({ success: false, error: 'المعرف المطلوب غير محدد للمصادرة' });
    }

    const lockKey = `kill-${driverUid}`;
    if (!acquireBackendLock(lockKey)) {
      return res.status(429).json({ success: false, error: 'طلب الصعق والتعطيل الجنائي قيد التنفيذ والمزامنة.' });
    }

    try {
      const driverRef = doc(db, 'users', driverUid);
      const driverSnap = await getDoc(driverRef);
      if (!driverSnap.exists()) {
        return res.status(404).json({ success: false, error: 'السائق غير موجود' });
      }

      await updateDoc(driverRef, {
        isBanned: true,
        immunityScore: 0.0,
        paidHoursRemaining: 0,
        subscriptionHours: 0,
        status: 'suspended',
        banReason: '[صعق جنائي سيادي فوري - إبطال صامت]',
      });

      return res.json({ success: true, message: 'تم الصعق الجنائي الكلي للهدف ومصادرة ساعاته وقفل الحساب' });
    } catch (err: any) {
      console.error('[Kill Switch Error]:', err);
      return res.status(500).json({ success: false, error: 'internal_server_error' });
    } finally {
      releaseBackendLock(lockKey);
    }
  });

  return router;
}
