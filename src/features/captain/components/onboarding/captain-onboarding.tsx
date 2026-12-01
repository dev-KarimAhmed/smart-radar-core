'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { Languages, ShieldCheck } from 'lucide-react';
import { navigateAuth } from '@/lib/auth-routing';
import { cn } from '@/lib/utils';
import { useDashboardLanguage } from '@/hooks/use-dashboard-language';
import { LegalDataAccuracyModal } from '@/shared/components/legal-data-accuracy-modal';
import { capturePendingWhatsAppGroupFromUrl } from '@/features/whatsapp-groups/contract';
import { capturePendingReferralFromUrl } from '@/features/referral/contract';
import { CaptainPersonalStep } from './captain-personal-step';
import { CaptainAffiliationStep } from './captain-affiliation-step';
import { CaptainVehicleStep } from './captain-vehicle-step';
import { CaptainActivationStep } from './captain-activation-step';
import { styles } from './captain-onboarding-styles';
import { useCaptainOnboarding } from './use-captain-onboarding';
import { CqmHelpButton } from '@/shared/components/cqm/cqm-help-button';

export function CaptainOnboarding() {
  const t = useTranslations('captainOnboarding');
  const { isArabic, setLanguage } = useDashboardLanguage();
  const [isHydrated, setIsHydrated] = React.useState(false);

  React.useEffect(() => {
    setIsHydrated(true);
    capturePendingWhatsAppGroupFromUrl();
    capturePendingReferralFromUrl();
  }, []);

  const {
    step,
    setStep,
    personal,
    setPersonal,
    rememberMe,
    handleRememberMeChange,
    affiliation,
    setAffiliation,
    vehicle,
    setVehicle,
    vehicleErrors,
    isSubmitting,
    showAccuracyModal,
    setShowAccuracyModal,
    confirmedEmail,
    captainOtpInput,
    setCaptainOtpInput,
    isVerifyingCaptainOtp,
    resendCountdown,
    isResending,
    handleVerifyCaptainOtp,
    handleResendConfirmation,
    handleOpenAccuracyAfterValidation,
    submitCaptainRegistration,
  } = useCaptainOnboarding(isArabic);

  if (!isHydrated) {
    return (
      <main className={styles.hydrationShell} aria-busy="true">
        <div className={styles.hydrationSpinner} aria-hidden="true" />
      </main>
    );
  }

  return (
    <main dir={isArabic ? 'rtl' : 'ltr'} className={styles.main}>
      <div className={styles.glow} />

      <button
        type="button"
        onClick={() => setLanguage(isArabic ? 'en' : 'ar')}
        className={cn(styles.langButton, isArabic ? styles.langButtonAr : styles.langButtonEn)}
      >
        <Languages className={styles.langIcon} aria-hidden="true" />
        {t('languageButton')}
      </button>

      <section className={styles.wrap}>
        <div className={cn(styles.card, 'relative')}>
          <CqmHelpButton topic="captainOnboardingCard" className="absolute top-4 end-4 z-10" />
          <header className={styles.header}>
            <div className={styles.badge}>
              <ShieldCheck className={styles.badgeIcon} aria-hidden="true" />
            </div>
            <p className={styles.brand}>{t('brand')}</p>
            <h1 className={styles.title}>{t('title')}</h1>
            <p className={styles.subtitle}>{t('subtitle')}</p>
          </header>

          {step === 1 ? (
            <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-2xl border border-white/10 bg-[#070B14] p-1">
              <button
                type="button"
                onClick={() => navigateAuth('register', 'rider')}
                className="flex items-center justify-center rounded-xl px-3 py-2 text-xs font-bold text-slate-300 transition hover:bg-white/5 hover:text-white cursor-pointer"
              >
                {isArabic ? 'تسجيل كراكب' : 'Register as Rider'}
              </button>
              <span className="flex items-center justify-center rounded-xl bg-[#14B8A6] px-3 py-2 text-xs font-black text-[#06101E] shadow-sm">
                {isArabic ? 'تسجيل ككابتن' : 'Register as Captain'}
              </span>
            </div>
          ) : null}

          {step !== 'done' ? (
            <div className={styles.stepRow}>
              <span className={styles.stepLabel}>{t('stepOf', { step })}</span>
              <span className={styles.stepName}>{t(`steps.${step}`)}</span>
            </div>
          ) : null}

          {step === 1 ? (
            <CaptainPersonalStep
              values={personal}
              onChange={setPersonal}
              rememberMe={rememberMe}
              onRememberMeChange={handleRememberMeChange}
              onNext={() => setStep(2)}
            />
          ) : step === 2 ? (
            <CaptainAffiliationStep
              onSelect={(type) => {
                setAffiliation(type);
                setStep(3);
              }}
              onBack={() => setStep(1)}
            />
          ) : step === 3 ? (
            <CaptainVehicleStep
              affiliation={affiliation}
              vehicle={vehicle}
              setVehicle={setVehicle}
              serverErrors={vehicleErrors}
              onBack={() => setStep(2)}
              onSubmit={() => void handleOpenAccuracyAfterValidation()}
              isSubmitting={isSubmitting}
              country={personal.countryIso}
            />
          ) : (
            <CaptainActivationStep
              confirmedEmail={confirmedEmail}
              captainOtpInput={captainOtpInput}
              setCaptainOtpInput={setCaptainOtpInput}
              isVerifyingCaptainOtp={isVerifyingCaptainOtp}
              resendCountdown={resendCountdown}
              isResending={isResending}
              isArabic={isArabic}
              onVerify={() => handleVerifyCaptainOtp()}
              onResend={handleResendConfirmation}
              onGoToLogin={() => navigateAuth('login', 'driver')}
            />
          )}

          {step !== 'done' ? (
            <p className={styles.hasAccountRow}>
              <span>{t('hasAccountPrompt')}</span>{' '}
              <button
                type="button"
                className={styles.hasAccountLink}
                onClick={() => navigateAuth('login', 'driver')}
              >
                {t('goToLogin')}
              </button>
            </p>
          ) : null}

          <button type="button" className={styles.backLink} onClick={() => navigateAuth('role')}>
            {t('backToRole')}
          </button>
        </div>
      </section>

      <LegalDataAccuracyModal
        isOpen={showAccuracyModal}
        onConfirm={() => {
          setShowAccuracyModal(false);
          void submitCaptainRegistration();
        }}
        onClose={() => setShowAccuracyModal(false)}
        isArabic={isArabic}
        isLoading={isSubmitting}
      />
    </main>
  );
}
