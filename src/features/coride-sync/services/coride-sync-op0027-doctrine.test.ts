import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController, CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE, CORIDE_SOVEREIGN_DOCTRINE_VERSION,
  ManualShortTripJoinButton, ScheduledSyncWindowCard, TripModeSelectorModal,
  assertCorideDoctrineCompliantMetadata, buildCorideDoctrineEnvelope, computeCorideH3Cell,
  containsForbiddenClientPricingKey, createRiderAdRequest, evaluateOfflinePrivateTripRecovery,
  evaluateScheduledPoolTransition, evaluateTripEndTimerPopup, evaluateVehicleStateTransition,
  freezeCaptainPricingSnapshot, getCorideH3SpatialAppearancePolicy, getCorideSovereignAdNetworkDoctrine,
  listCaptainPriceExchangeOffers, prepareUiDeterministicOptionsDisplay, publishCaptainAvailabilityAd,
  recordAutonomousMutualConsent, shouldStopAcceptingNewRequests, withdrawAdOrConsentWithoutPenalty,
} from '../contract';
import {
  SemiVirtualCorideStore, handleCreateReservationRequest, handleHealthRequest,
  handleManualShortTripJoinRequest, handleMatchCandidatesRequest, handleReleaseReservationRequest,
  handleScheduledPoolRequest, recordOfflinePrivateTripRecoveryAudit, recordTripEndTimerAudit,
  type CorideSandboxRouteDeps,
} from '../server-contract';

const ROOT = process.cwd();
const NOW_MS = Date.parse('2026-12-04T10:00:00.000Z');
const AMMAN_A = { lat: 31.9539, lng: 35.9106 };
const AMMAN_B = { lat: 31.995, lng: 35.86 };
const TRIP_UUID = '11111111-1111-4111-8111-111111111111';
const RES_UUID = '22222222-2222-4222-8222-222222222222';
const CAPTAIN_UUID = '33333333-3333-4333-8333-333333333333';
const RIDER_UUID = '44444444-4444-4444-8444-444444444444';

function makeDeps(overrides: Partial<CorideSandboxRouteDeps> = {}): CorideSandboxRouteDeps {
  return {
    env: { NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true', CORIDE_SYNC_ENABLED: 'true' },
    nowMs: NOW_MS,
    getClientIp: () => '198.51.100.27',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: CAPTAIN_UUID, role: 'CAPTAIN' } }),
    ...overrides,
  };
}

function makePost(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

async function runOp0027DoctrineTests(): Promise<void> {
  let passed = 0;

  // 1. Frozen Single Source of Truth (SSOT) for all 7 Sovereign Digital Ad Network Doctrine clauses
  const doc = getCorideSovereignAdNetworkDoctrine();
  assert.equal(doc, CORIDE_SOVEREIGN_AD_NETWORK_DOCTRINE);
  assert.equal(Object.isFrozen(doc), true);
  assert.equal(Object.isFrozen(doc.clausesArabic), true);
  assert.equal(doc.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);
  assert.equal(doc.networkModel, 'DIGITAL_ADVERTISING_NETWORK');
  assert.equal(doc.interactionModel, 'AUTONOMOUS_REQUEST_OFFER_CONSENT_EXCHANGE');
  assert.equal(doc.imposesPrices, false);
  assert.equal(doc.providesCaptainPricingVenue, true);
  assert.equal(doc.intervenesInDisputes, false);
  assert.equal(doc.imposesOperationalRestrictionsOnUsers, false);
  assert.equal(doc.penalizesUsers, false);
  assert.equal(doc.suppressesOrShadowbansUsers, false);
  assert.equal(doc.takesCommission, false);
  assert.equal(doc.platformCommissionPercent, 0);
  assert.equal(doc.platformImposedDiscountPercent, 0);
  assert.equal(doc.platformImposedPenaltyAmount, 0);
  assert.equal(doc.forcesUserCommitment, false);
  assert.equal(doc.publishesCaptainAvailabilityAdsAndRiderRequests, true);
  assert.equal(doc.mutualUserBlocksAreUserInitiatedNotPlatformSuppression, true);
  assert.equal(doc.clausesArabic.length, 7);

  assert.equal(assertCorideDoctrineCompliantMetadata(buildCorideDoctrineEnvelope() as unknown as Record<string, unknown>).compliant, true);
  const badCheck = assertCorideDoctrineCompliantMetadata({
    imposesPrices: true, intervenesInDisputes: true, imposesOperationalRestrictionsOnUsers: true,
    penalizesUsers: true, suppressesOrShadowbansUsers: true, takesCommission: true,
    forcesUserCommitment: true, platformCommissionPercent: 10, platformImposedDiscountPercent: 5, platformImposedPenaltyAmount: 2,
  });
  assert.equal(badCheck.compliant, false);
  for (const code of [
    'PLATFORM_PRICE_IMPOSITION_FORBIDDEN', 'DISPUTE_INTERVENTION_FORBIDDEN', 'OPERATIONAL_RESTRICTIONS_FORBIDDEN',
    'USER_PENALTIES_FORBIDDEN', 'USER_SUPPRESSION_FORBIDDEN', 'NON_ZERO_PLATFORM_COMMISSION_FORBIDDEN', 'FORCED_COMMITMENT_FORBIDDEN',
  ]) {
    assert.ok(badCheck.violations.includes(code), `Missing violation ${code}`);
  }
  passed += 1;

  // 2. Digital Ad Exchange Engine: Captain Availability Ad -> Rider Request -> Price Exchange -> Autonomous Consent -> Penalty-Free Withdrawal
  const ad1 = publishCaptainAvailabilityAd({
    adId: 'ad-cap-1', captainId: CAPTAIN_UUID, origin: AMMAN_A, destination: AMMAN_B, declaredAvailableSeats: 3,
    pricingVenue: {
      captainId: CAPTAIN_UUID, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5,
      shortTripMaxMeters: 2000, optionalShareDiscountPercent: 10, frozenAt: '2026-12-04T09:50:00.000Z',
    },
    publishedAt: '2026-12-04T09:55:00.000Z',
  });
  const ad2 = publishCaptainAvailabilityAd({
    adId: 'ad-cap-2', captainId: '55555555-5555-4555-8555-555555555555', origin: AMMAN_A, destination: AMMAN_B, declaredAvailableSeats: 2,
    pricingVenue: {
      captainId: '55555555-5555-4555-8555-555555555555', perKmRate: 0.25, perMinuteRate: 0.04, minimumFare: 1.25,
      shortTripMaxMeters: null, optionalShareDiscountPercent: null, frozenAt: '2026-12-04T09:50:00.000Z',
    },
    publishedAt: '2026-12-04T09:56:00.000Z',
  });
  const riderReq = createRiderAdRequest({
    requestId: 'req-rider-1', riderId: RIDER_UUID, origin: AMMAN_A, destination: AMMAN_B,
    requestedSeats: 1, estimatedDistanceMeters: 6000, estimatedDurationSeconds: 600, createdAt: '2026-12-04T10:00:00.000Z',
  });
  assert.equal(riderReq.createsConfirmedBooking, false);
  assert.equal(riderReq.forcesUserCommitment, false);

  const exchange = listCaptainPriceExchangeOffers({
    request: riderReq, publishedAds: [ad1, ad2],
    isMutualBlockedPair: (a, b) => a === ad2.captainId && b === RIDER_UUID,
  });
  assert.equal(exchange.platformSuppressedCount, 0);
  assert.equal(exchange.excludedByMutualUserBlocks, 1);
  assert.equal(exchange.offers.length, 1);
  assert.equal(exchange.offers[0].adId, 'ad-cap-1');
  assert.equal(exchange.offers[0].piiStripped, true);
  assert.equal(exchange.offers[0].platformCommissionPercent, 0);
  assert.equal(exchange.llmUsed, false);

  const consent = recordAutonomousMutualConsent({
    ad: ad1, request: riderReq, riderSelectedOffer: true, captainAcceptedRequest: true, recordedAt: '2026-12-04T10:01:00.000Z',
  });
  assert.equal(consent.platformEnforcedContract, false);
  assert.equal(consent.forcesUserCommitment, false);
  assert.equal(consent.intervenesInDisputes, false);
  assert.equal(consent.platformCommissionPercent, 0);
  assert.equal(consent.withdrawalPenaltyAmount, 0);

  const withdrawal = withdrawAdOrConsentWithoutPenalty({
    targetType: 'MUTUAL_CONSENT', targetId: consent.consentExchangeId, withdrawnByUserId: RIDER_UUID, withdrawnAt: '2026-12-04T10:02:00.000Z',
  });
  assert.equal(withdrawal.penaltyAmount, 0);
  assert.equal(withdrawal.accountSuppressedOrShadowbanned, false);
  assert.equal(withdrawal.operationalRestrictionApplied, false);
  assert.equal(withdrawal.disputeOpenedByPlatform, false);
  passed += 1;

  // 3. Voluntary captain override & non-binding controls + audit trail + forbidden coercion keys
  const voluntaryTransition = evaluateVehicleStateTransition({
    currentState: 'OFFLINE_PRIVATE_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 1, remainingBoardedPassengers: 0, voluntaryCaptainOverride: true,
  });
  assert.equal(voluntaryTransition.allowed, true);
  assert.equal(voluntaryTransition.reason, 'CAPTAIN_VOLUNTARY_AD_STATUS_UPDATE');

  const recoveryOverride = evaluateOfflinePrivateTripRecovery({
    captainId: CAPTAIN_UUID, currentState: 'OFFLINE_PRIVATE_TRIP', trigger: 'RECONNECT', confirmation: 'COMPLETED_OR_ENDED',
    activeReservationsCount: 1, remainingBoardedPassengers: 0, captainConfirmedReadiness: true, voluntaryCaptainOverride: true, recordedAt: '2026-12-04T10:05:00.000Z',
  });
  assert.equal(recoveryOverride.canReturnAvailable, true);
  assert.equal(recoveryOverride.platformImposedRestriction, false);
  assert.equal(recoveryOverride.penalizesUsers, false);
  assert.equal(recoveryOverride.doctrine?.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);

  const intake = shouldStopAcceptingNewRequests({
    availableSeats: 2, tripClosedOrEnded: false, hasSafeValidSegment: false, captainPausedIntake: false, routeFeasibilitySatisfied: true,
  });
  assert.deepEqual(intake.captainDeclaredReasons, []);
  assert.deepEqual(intake.advisorySignals, ['NO_SAFE_VALID_SEGMENT']);
  assert.equal(intake.platformImposedRestriction, false);
  assert.equal(intake.doctrine?.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);

  const sched = evaluateScheduledPoolTransition({ minutesUntilDeparture: 40, riderConfirmed: true, captainLocked: true });
  assert.equal(sched.platformLocksCaptain, false);
  assert.equal(sched.platformEnforcesCommitment, false);
  assert.equal(sched.penalizesWithdrawal, false);
  assert.equal(sched.intervenesInDisputes, false);
  assert.equal(sched.doctrine?.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);

  assert.equal(prepareUiDeterministicOptionsDisplay([{ candidateId: 'c1' }]).doctrine?.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);
  assert.equal(getCorideH3SpatialAppearancePolicy().doctrine.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);
  assert.equal(
    evaluateTripEndTimerPopup({ tripId: TRIP_UUID, requestId: 'r1', deviceReferenceTimeMs: NOW_MS, currentTimeMs: NOW_MS + 600_000, hasRecordedEnd: false }).doctrine?.doctrineVersion,
    CORIDE_SOVEREIGN_DOCTRINE_VERSION,
  );
  for (const key of ['commissionPercent', 'platformFee', 'disputeFee', 'userRestrictionFlag', 'shadowbanFlag']) {
    assert.equal(containsForbiddenClientPricingKey({ [key]: 1 }), true, `Expected forbidden key: ${key}`);
  }

  const store = new SemiVirtualCorideStore();
  const auditRec = recordOfflinePrivateTripRecoveryAudit(store, {
    captainId: CAPTAIN_UUID, currentState: 'OFFLINE_PRIVATE_TRIP', trigger: 'RECONNECT', confirmation: 'COMPLETED_OR_ENDED',
    activeReservationsCount: 0, remainingBoardedPassengers: 0, captainConfirmedReadiness: true, recordedAt: '2026-12-04T10:05:00.000Z',
  });
  assert.equal(auditRec.auditEvent.payload.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);
  assert.equal(auditRec.auditEvent.payload.platformCommissionPercent, 0);
  const timerAudit = recordTripEndTimerAudit(store, {
    actorId: CAPTAIN_UUID,
    timerInput: { tripId: TRIP_UUID, requestId: 'r1', deviceReferenceTimeMs: NOW_MS, currentTimeMs: NOW_MS + 600_000, hasRecordedEnd: false },
  });
  assert.equal(timerAudit.auditEvent.payload.doctrineVersion, CORIDE_SOVEREIGN_DOCTRINE_VERSION);
  passed += 1;

  // 4. All 6 API Handlers carry compliant doctrine envelope + UI components render single-source Arabic doctrine + browser-safety audit
  const hRes = await handleHealthRequest(new Request('http://localhost:3000/api/coride-sync/health'), makeDeps());
  const mRes = await handleMatchCandidatesRequest(makePost('http://localhost:3000/api/coride-sync/match/candidates', { tripId: TRIP_UUID }), makeDeps());
  const rRes = await handleCreateReservationRequest(
    makePost('http://localhost:3000/api/coride-sync/reservations', {
      tripId: TRIP_UUID, seatsRequested: 1,
      consentSnapshot: { explicitlyConsented: true, passengerId: RIDER_UUID, tripId: TRIP_UUID, agreementVersion: 'v1', consentRecordedAt: '2026-12-04T10:00:00.000Z', baseFareBeforeDiscount: 2 },
    }, { 'idempotency-key': 'idem-doc-res-01' }),
    makeDeps({ verifyUser: async () => ({ status: 'ok', user: { id: RIDER_UUID, role: 'RIDER' } }) }),
  );
  const relRes = await handleReleaseReservationRequest(
    makePost('http://localhost:3000/api/coride-sync/reservations/release', { reservationId: RES_UUID, targetStage: 'CANCELLED' }, { 'idempotency-key': 'idem-doc-rel-01' }),
    makeDeps(),
  );
  const mjRes = await handleManualShortTripJoinRequest(
    makePost('http://localhost:3000/api/coride-sync/manual-join', {
      tripId: TRIP_UUID, passengerRequestId: 'req-1', isMasterTripActive: true, hasMasterRouteReference: true,
      passengerLat: AMMAN_A.lat, passengerLng: AMMAN_A.lng, passengerH3: computeCorideH3Cell(AMMAN_A.lat, AMMAN_A.lng),
      distanceToMasterCorridorMeters: 100, directionAlignedWithoutReverse: true, passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true, activatedAt: '2026-12-04T10:00:00.000Z',
    }, { 'idempotency-key': 'idem-doc-mj-01' }),
    makeDeps(),
  );
  const spRes = await handleScheduledPoolRequest(
    makePost('http://localhost:3000/api/coride-sync/scheduled-pool', {
      desiredDepartureAt: '2026-12-05T10:00:00.000Z', originLat: AMMAN_A.lat, originLng: AMMAN_A.lng,
      destinationLat: AMMAN_B.lat, destinationLng: AMMAN_B.lng, requestedSeats: 1,
    }, { 'idempotency-key': 'idem-doc-sp-01' }),
    makeDeps(),
  );
  for (const out of [hRes, mRes, rRes, relRes, mjRes, spRes]) {
    assert.equal(assertCorideDoctrineCompliantMetadata(out.body.doctrine as Record<string, unknown>).compliant, true);
  }

  const flags = { clientFlag: 'true', serverFlag: 'true' } as const;
  assert.ok(renderToStaticMarkup(React.createElement(TripModeSelectorModal, { ...flags, isShortTripByCaptainTable: false, onSelectMode: () => {} })).includes('شبكة إعلانات رقمية'));
  assert.ok(renderToStaticMarkup(React.createElement(ScheduledSyncWindowCard, { ...flags, minutesUntilDeparture: 75, riderConfirmed: false, captainLocked: false })).includes('رغبته بالموعد ذاتيًا'));
  assert.ok(renderToStaticMarkup(React.createElement(ManualShortTripJoinButton, {
    ...flags, isShortTripStarted: true,
    joinInput: {
      tripId: TRIP_UUID, passengerRequestId: 'req-1', isMasterTripActive: true, hasMasterRouteReference: true,
      passengerLat: AMMAN_A.lat, passengerLng: AMMAN_A.lng, passengerH3: computeCorideH3Cell(AMMAN_A.lat, AMMAN_A.lng),
      distanceToMasterCorridorMeters: 90, directionAlignedWithoutReverse: true, passengerConsentRecorded: true,
      captainAcknowledgmentRecorded: true, activatedAt: '2026-12-04T10:00:00.000Z', idempotencyKey: 'idem-ui-doc-01',
    },
  })).includes('0% عمولة'));
  const agreement = freezeCaptainPricingSnapshot({
    tripId: TRIP_UUID,
    rule: { captainId: CAPTAIN_UUID, perKmRate: 0.35, perMinuteRate: 0.05, minimumFare: 1.5, shortTripMaxMeters: null, optionalShareDiscountPercent: null, frozenAt: '2026-12-04T09:50:00.000Z', agreementVersion: 'v1' },
  });
  assert.ok(renderToStaticMarkup(React.createElement(BoardingSequenceController, {
    ...flags, frozenAgreement: agreement,
    passengers: [{ requestId: 'r1', passengerId: RIDER_UUID, displayLabel: 'أحمد', distanceMeters: 5000, durationSeconds: 500, boarded: true, droppedOff: false }],
    tripEndPrompt: evaluateTripEndTimerPopup({ tripId: TRIP_UUID, requestId: 'r1', deviceReferenceTimeMs: NOW_MS, currentTimeMs: NOW_MS + 650_000, hasRecordedEnd: false }),
  })).includes('0% عمولة'));

  for (const rel of ['src/features/coride-sync/services/coride-sovereign-doctrine.ts', 'src/features/coride-sync/services/coride-ad-exchange.ts']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]node:/);
    assert.doesNotMatch(src, /\bBuffer\./);
  }
  passed += 1;

  console.log(`✅ Co-Ride Sync OP-CORIDE-0027 Sovereign Digital Ad Network Doctrine tests passed (${passed}/${passed}).`);
}

runOp0027DoctrineTests().catch((err) => {
  console.error('❌ Co-Ride Sync OP-CORIDE-0027 Doctrine tests failed:', err);
  process.exit(1);
});
