import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { saveCaptainContract } from '@/server/services/contract-pdf-service';
import { sendCaptainContractEmail } from '@/server/services/email-service';
import { getVerifiedUser } from '@/shared/server/api-auth-guard';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const caller = await getVerifiedUser(req, { allowSuspended: true });
    if (!caller) {
      return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
    }

    const callerRole = String(caller.role || '').toUpperCase();
    if (callerRole !== 'CAPTAIN' && callerRole !== 'DRIVER') {
      return NextResponse.json({ success: false, error: 'forbidden_captain_role_required' }, { status: 403 });
    }

    const captainId = caller.id;

    // Fetch caller profile and captain vehicle details
    const [{ data: profile }, { data: capProfile }] = await Promise.all([
      supabaseAdmin.from('profiles').select('*').eq('id', captainId).maybeSingle(),
      supabaseAdmin.from('captain_profiles').select('*').eq('id', captainId).maybeSingle(),
    ]);

    if (!profile) {
      return NextResponse.json({ success: false, error: 'profile_not_found' }, { status: 404 });
    }

    const profileRole = String(profile.role || '').toUpperCase();
    if (profileRole !== 'CAPTAIN' && profileRole !== 'DRIVER') {
      return NextResponse.json({ success: false, error: 'forbidden_captain_role_required' }, { status: 403 });
    }

    const clientIp = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || undefined;
    const fullName = profile.full_name || 'كابتن معلن';
    const phone = profile.phone || '';
    const email = profile.email || caller.email || '';
    const licenseNumber = capProfile?.license_number;
    const plateNumber = capProfile?.plate_number || profile.vehicle_plate;
    const vehicleMake = profile.vehicle_make || capProfile?.vehicle_brand;
    const vehicleModel = capProfile?.vehicle_model;
    const vehicleYear = profile.vehicle_year || capProfile?.vehicle_year;

    // 1. Generate certified contract & persist to sovereign storage
    const contractRes = await saveCaptainContract({
      captainId,
      fullName,
      phone,
      email,
      licenseNumber,
      plateNumber,
      vehicleMake,
      vehicleModel,
      vehicleYear,
      governorate: profile.governorate,
      district: profile.district,
      ipAddress: clientIp,
      contractVersion: 'V2.6-Secured',
    });

    // 2. Asynchronously send the Captain Contract email with PDF attached
    if (email) {
      void sendCaptainContractEmail({
        to: email,
        captainName: fullName,
        pdfBuffer: contractRes.pdfBuffer,
        contractHash: contractRes.contractHash,
        acceptedAt: contractRes.acceptedAt,
        lang: (profile.preferred_language as any) || 'ar',
      }).catch((emailErr) => {
        console.warn('[Contract Activate API] Email delivery warning:', emailErr);
      });
    }

    const now = new Date();
    const existingSubscribedAt = (profile as Record<string, unknown>).ad_package_subscribed_at as string | undefined;
    const existingExpiresAt = (profile as Record<string, unknown>).ad_package_expires_at as string | undefined;
    const subscribedAtIso = existingSubscribedAt || now.toISOString();
    const expiresAtIso =
      existingExpiresAt || new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const packageStillActive = new Date(expiresAtIso).getTime() > now.getTime();

    // Persist 30-day free Launch Package activation cleanly on profiles + auth metadata
    const { error: pkgUpdateErr } = await supabaseAdmin
      .from('profiles')
      .update({
        ad_package_active: packageStillActive,
        ad_package_subscribed_at: subscribedAtIso,
        ad_package_expires_at: expiresAtIso,
        updated_at: now.toISOString(),
      })
      .eq('id', captainId);
    if (pkgUpdateErr) {
      console.warn('[Contract Activate API] profiles ad_package update warning:', pkgUpdateErr.message);
    }

    try {
      const { data: authData } = await supabaseAdmin.auth.admin.getUserById(captainId);
      const currentMeta = (authData?.user?.user_metadata || {}) as Record<string, unknown>;
      await supabaseAdmin.auth.admin.updateUserById(captainId, {
        user_metadata: {
          ...currentMeta,
          ad_package_active: packageStillActive,
          ad_package_subscribed_at: subscribedAtIso,
          ad_package_expires_at: expiresAtIso,
        },
      });
    } catch (metaErr) {
      console.warn('[Contract Activate API] user_metadata package sync warning:', metaErr);
    }

    return NextResponse.json({
      success: true,
      contractHash: contractRes.contractHash,
      acceptedAt: contractRes.acceptedAt,
      adPackage: {
        active: packageStillActive,
        subscribedAt: subscribedAtIso,
        expiresAt: expiresAtIso,
      },
      version: 'V2.6-Secured',
    });
  } catch (err: any) {
    console.error('[Captain Contract Activate API Error]:', err);
    return NextResponse.json(
      { success: false, error: 'internal_activation_error' },
      { status: 500 }
    );
  }
}
