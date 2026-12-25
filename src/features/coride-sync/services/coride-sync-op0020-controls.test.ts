import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  CORIDE_TRIP_END_PROMPT_MINUTES,
  CORIDE_TRIP_END_PROMPT_MS,
  CORIDE_UI_MAX_DISPLAY_OPTIONS,
  assertServerBatchWithinConstitutionalBounds,
  computeCorideH3Cell,
  evaluateOfflinePrivateTripRecovery,
  evaluateTripEndTimerPopup,
  freezeCaptainPricingSnapshot,
  getCorideH3SpatialAppearancePolicy,
  prepareUiDeterministicOptionsDisplay,
  type BoardingPassengerItem,
  type SovereignPricingRule,
} from '../contract';
import {
  SemiVirtualCorideStore,
  recordOfflinePrivateTripRecoveryAudit,
  recordTripEndTimerAudit,
} from '../server-contract';

const CAPTAIN_ID = '33333333-3333-4333-8333-333333333333';
const TRIP_ID = 'cccc1111-1111-4111-8111-111111111111';

const SAMPLE_RULE: SovereignPricingRule = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.35,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 15,
  frozenAt: '2026-12-03T12:00:00.000Z',
  agreementVersion: 'v1.2-amman',
};

test('OP-CORIDE-0020 (1): UI 9-options display ceiling vs. 3-5 PII-free server batch & H3 Res 9 policy', () => {
  const rawOptions = Array.from({ length: 14 }, (_, idx) => ({
    optionId: `opt-${idx + 1}`,
    h3Cell: computeCorideH3Cell(31.95 + idx * 0.001, 35.91),
    label: `نقطة انطلاق ${idx + 1}`,
    phone: '+962790000000',
    fullName: 'اسم شخصي ممنوع',
    email: 'pii@example.com',
  }));

  const prepared = prepareUiDeterministicOptionsDisplay(rawOptions);
  assert.equal(CORIDE_UI_MAX_DISPLAY_OPTIONS, 9);
  assert.equal(prepared.cappedCount, 9);
  assert.equal(prepared.options.length, 9);
  assert.equal(prepared.maxUiDisplayOptions, 9);
  assert.deepEqual(prepared.serverBatchRange, { min: 3, max: 5 });
  assert.equal(prepared.piiStripped, true);
  assert.equal(prepared.llmUsed, false);
  assert.equal(prepared.createsConfirmedBooking, false);
  assert.equal(prepared.imposesFinancialObligation, false);
  assert.equal(prepared.platformImposedDiscountPercent, 0);

  for (const opt of prepared.options) {
    assert.equal('phone' in opt, false);
    assert.equal('fullName' in opt, false);
    assert.equal('email' in opt, false);
  }

  assert.equal(assertServerBatchWithinConstitutionalBounds(3).withinTargetRange, true);
  assert.equal(assertServerBatchWithinConstitutionalBounds(5).withinTargetRange, true);
  assert.equal(assertServerBatchWithinConstitutionalBounds(6).valid, false);
  assert.equal(assertServerBatchWithinConstitutionalBounds(9).valid, false);

  const policy = getCorideH3SpatialAppearancePolicy();
  assert.equal(policy.h3Resolution, 9);
  assert.equal(policy.instantRingK, 1);
  assert.equal(policy.ringCExcludedInInstantScan, true);
  assert.equal(policy.h3AloneReplacesOsrmOrGeometry, false);
  assert.equal(policy.llmUsed, false);
});

test('OP-CORIDE-0020 (2): OFFLINE_PRIVATE_TRIP recovery enforces verification hold, readiness gate, and coride_audit_events', () => {
  const store = new SemiVirtualCorideStore();

  // Reconnect with PENDING_CONFIRMATION -> stays suspended, NEVER auto-returns or auto-ends
  const pending = recordOfflinePrivateTripRecoveryAudit(store, {
    captainId: CAPTAIN_ID,
    currentState: 'OFFLINE_PRIVATE_TRIP',
    trigger: 'RECONNECT',
    confirmation: 'PENDING_CONFIRMATION',
    activeReservationsCount: 0,
    remainingBoardedPassengers: 0,
    captainConfirmedReadiness: false,
    recordedAt: '2026-12-03T12:10:00.000Z',
  });
  assert.equal(pending.decision.nextState, 'OFFLINE_PRIVATE_TRIP');
  assert.equal(pending.decision.suspensionHoldActive, true);
  assert.equal(pending.decision.requiresExplicitConfirmationPrompt, true);
  assert.equal(pending.decision.canCreateNewTrip, false);
  assert.equal(pending.decision.canAcceptNewRequests, false);
  assert.equal(pending.decision.canReturnAvailable, false);
  assert.equal(pending.decision.autoCancelled, false);
  assert.equal(pending.decision.autoEnded, false);
  assert.equal(pending.decision.autoReturnedToRadar, false);
  assert.equal(pending.auditEvent.actionType, 'OFFLINE_PRIVATE_TRIP_RECOVERY');

  // Confirmed STILL_ONGOING -> stays offline
  const ongoing = evaluateOfflinePrivateTripRecovery({
    captainId: CAPTAIN_ID,
    currentState: 'OFFLINE_PRIVATE_TRIP',
    trigger: 'SESSION_REOPEN',
    confirmation: 'STILL_ONGOING',
    activeReservationsCount: 0,
    remainingBoardedPassengers: 0,
    captainConfirmedReadiness: true,
    recordedAt: '2026-12-03T12:12:00.000Z',
  });
  assert.equal(ongoing.nextState, 'OFFLINE_PRIVATE_TRIP');
  assert.equal(ongoing.canReturnAvailable, false);

  // Confirmed COMPLETED_OR_ENDED without readiness -> STILL blocked
  const noReadiness = evaluateOfflinePrivateTripRecovery({
    captainId: CAPTAIN_ID,
    currentState: 'OFFLINE_PRIVATE_TRIP',
    trigger: 'RECONNECT',
    confirmation: 'COMPLETED_OR_ENDED',
    activeReservationsCount: 0,
    remainingBoardedPassengers: 0,
    captainConfirmedReadiness: false,
    recordedAt: '2026-12-03T12:15:00.000Z',
  });
  assert.equal(noReadiness.nextState, 'OFFLINE_PRIVATE_TRIP');
  assert.equal(noReadiness.canReturnAvailable, false);

  // Confirmed COMPLETED_OR_ENDED with operational blocker -> STILL blocked
  const withBlocker = evaluateOfflinePrivateTripRecovery({
    captainId: CAPTAIN_ID,
    currentState: 'OFFLINE_PRIVATE_TRIP',
    trigger: 'RECONNECT',
    confirmation: 'COMPLETED_OR_ENDED',
    activeReservationsCount: 1,
    remainingBoardedPassengers: 0,
    captainConfirmedReadiness: true,
    recordedAt: '2026-12-03T12:16:00.000Z',
  });
  assert.equal(withBlocker.nextState, 'OFFLINE_PRIVATE_TRIP');
  assert.equal(withBlocker.canReturnAvailable, false);

  // Confirmed COMPLETED_OR_ENDED + zero blockers + explicit readiness -> AVAILABLE + audited
  const recovered = recordOfflinePrivateTripRecoveryAudit(store, {
    captainId: CAPTAIN_ID,
    currentState: 'OFFLINE_PRIVATE_TRIP',
    trigger: 'RECONNECT',
    confirmation: 'COMPLETED_OR_ENDED',
    activeReservationsCount: 0,
    remainingBoardedPassengers: 0,
    captainConfirmedReadiness: true,
    recordedAt: '2026-12-03T12:20:00.000Z',
  });
  assert.equal(recovered.decision.nextState, 'AVAILABLE');
  assert.equal(recovered.decision.suspensionHoldActive, false);
  assert.equal(recovered.decision.canCreateNewTrip, true);
  assert.equal(recovered.decision.canAcceptNewRequests, true);
  assert.equal(recovered.decision.canReturnAvailable, true);
  assert.equal(recovered.auditEvent.outcome, 'RECOVERED_TO_AVAILABLE_WITH_READINESS');
  assert.equal(store.getAuditEvents().length, 2);
});

test('OP-CORIDE-0020 (3): 10-minute trip-end timer activates non-forced popup + chime + audit + UI modal without silent termination', () => {
  const store = new SemiVirtualCorideStore();
  const baseMs = Date.parse('2026-12-03T12:00:00.000Z');
  const h3Cell = computeCorideH3Cell(31.9539, 35.9106);

  assert.equal(CORIDE_TRIP_END_PROMPT_MINUTES, 10);
  assert.equal(CORIDE_TRIP_END_PROMPT_MS, 600_000);

  // Below 10 minutes -> no popup
  const below = evaluateTripEndTimerPopup({
    tripId: TRIP_ID,
    requestId: 'req-1',
    deviceReferenceTimeMs: baseMs,
    currentTimeMs: baseMs + 599_999,
    hasRecordedEnd: false,
    coordinateH3Cell: h3Cell,
  });
  assert.equal(below.showEndTripPopup, false);
  assert.equal(below.chimeEnabled, false);
  assert.equal(below.silentForcedTermination, false);

  // Exactly 10 minutes elapsed without recorded end -> chime + popup modal, ZERO silent termination / penalty
  const prompted = recordTripEndTimerAudit(store, {
    actorId: CAPTAIN_ID,
    timerInput: {
      tripId: TRIP_ID,
      requestId: 'req-1',
      deviceReferenceTimeMs: baseMs,
      currentTimeMs: baseMs + 600_000,
      hasRecordedEnd: false,
      coordinateH3Cell: h3Cell,
    },
  });
  assert.equal(prompted.decision.thresholdReached, true);
  assert.equal(prompted.decision.chimeEnabled, true);
  assert.equal(prompted.decision.showEndTripPopup, true);
  assert.equal(prompted.decision.deliveryChannel, 'POPUP_MODAL_ONLY');
  assert.equal(prompted.decision.silentForcedTermination, false);
  assert.equal(prompted.decision.otherPassengersEnded, false);
  assert.equal(prompted.decision.platformImposedDiscountPercent, 0);
  assert.equal(prompted.decision.platformImposedPenaltyAmount, 0);
  assert.equal(prompted.auditEvent.actionType, 'TRIP_END_10M_POPUP_CHECK');
  assert.equal(prompted.auditEvent.outcome, 'PROMPT_USER_END_TRIP_POPUP');

  // BoardingSequenceController renders the non-forced 10-minute verification popup when active
  const frozen = freezeCaptainPricingSnapshot({ tripId: TRIP_ID, rule: SAMPLE_RULE });
  const passengers: BoardingPassengerItem[] = [
    {
      requestId: 'req-1',
      passengerId: 'p1',
      displayLabel: 'أحمد',
      distanceMeters: 6000,
      durationSeconds: 600,
      boarded: true,
      droppedOff: false,
    },
  ];
  const html = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      clientFlag: 'true',
      serverFlag: 'true',
      frozenAgreement: frozen,
      passengers,
      tripEndPrompt: prompted.decision,
    }),
  );
  assert.match(html, /تنبيه 10 دقائق/);
  assert.match(html, /تأكيد إنهاء المقطع/);
  assert.match(html, /ما زالت جارية/);
});
