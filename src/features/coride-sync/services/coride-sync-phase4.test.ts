import assert from 'node:assert/strict';
import {
  applyOptionalShareDiscount,
  calculateBaseTripFare,
  evaluatePassengerDropoffContinuity,
  evaluateScheduledPoolTransition,
  evaluateVehicleStateTransition,
  freezeCaptainPricingSnapshot,
  preserveStateOnDisconnectOrTimeout,
  recordPassengerConsent,
  resolveScheduledWindowStage,
  resolveTripStartSequence,
  shouldStopAcceptingNewRequests,
  validateScheduledPoolEntryWindow,
  type ActiveRidePassengerLeg,
  type SovereignPricingRule,
} from '../contract';

const CAPTAIN_ID = '11111111-1111-4111-8111-111111111111';
const TRIP_ID = 'aaaa1111-1111-4111-8111-111111111111';

const CAPTAIN_RULE_WITH_OPTIONAL_DISCOUNT: SovereignPricingRule = {
  captainId: CAPTAIN_ID,
  perKmRate: 0.4,
  perMinuteRate: 0.05,
  minimumFare: 1.5,
  shortTripMaxMeters: 1500,
  optionalShareDiscountPercent: 20,
  frozenAt: '2026-12-03T09:00:00.000Z',
  agreementVersion: 'v1.0-amman',
};

const CAPTAIN_RULE_NO_DISCOUNT: SovereignPricingRule = {
  ...CAPTAIN_RULE_WITH_OPTIONAL_DISCOUNT,
  optionalShareDiscountPercent: null,
};

async function runTests(): Promise<void> {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  console.log('Running Co-Ride Sync Phase 4 Sovereign Pricing, Boarding, State & Schedule Suite...');

  await check('1. Sovereign captain pricing freezes immutably with 0 platform-imposed discounts/penalties', () => {
    const frozen = freezeCaptainPricingSnapshot({
      tripId: TRIP_ID,
      rule: CAPTAIN_RULE_WITH_OPTIONAL_DISCOUNT,
    });
    assert.equal(frozen.immutable, true);
    assert.equal(frozen.platformImposedDiscountPercent, 0);
    assert.equal(frozen.platformImposedPenaltyAmount, 0);
    assert.equal(Object.isFrozen(frozen) && Object.isFrozen(frozen.rule), true);
    assert.throws(() => {
      (frozen.rule as { perKmRate: number }).perKmRate = 9.99;
    }, TypeError);

    // Base fare calculation respects minimumFare and exact route geometry
    const normalFare = calculateBaseTripFare({
      distanceMeters: 10000, // 10 km * 0.4 = 4.00
      durationSeconds: 1200, // 20 min * 0.05 = 1.00 => 5.00
      rule: frozen.rule,
    });
    assert.equal(normalFare, 5.0);

    const shortFare = calculateBaseTripFare({
      distanceMeters: 500,
      durationSeconds: 120,
      rule: frozen.rule,
    });
    assert.equal(shortFare, 1.5);

    // Passenger 1 pays 100% if alone OR if 1 request booked multiple seats (distinct requests < 2)
    assert.equal(
      applyOptionalShareDiscount({ baseFare: 5.0, optionalDiscountPercent: 20, activeDistinctRequestsCount: 1 }),
      5.0,
    );
    // Zero platform discount if captain sets optionalShareDiscountPercent = null
    assert.equal(
      applyOptionalShareDiscount({
        baseFare: 5.0,
        optionalDiscountPercent: CAPTAIN_RULE_NO_DISCOUNT.optionalShareDiscountPercent,
        activeDistinctRequestsCount: 3,
      }),
      5.0,
    );
    // Optional captain discount applies ONLY when >= 2 distinct active requests share the ride
    assert.equal(
      applyOptionalShareDiscount({ baseFare: 5.0, optionalDiscountPercent: 20, activeDistinctRequestsCount: 2 }),
      4.0,
    );
  });

  await check('2. Explicit passenger consent records identity, version, timestamp, and pre-discount fare', () => {
    const consent = recordPassengerConsent({
      passengerId: 'rider-1',
      tripId: TRIP_ID,
      agreementVersion: 'v1.0-amman',
      consentRecordedAt: '2026-12-03T09:05:00.000Z',
      explicitlyConsented: true,
      baseFareBeforeDiscount: 5.0,
    });
    assert.equal(consent.explicitlyConsented, true);
    assert.equal(consent.baseFareBeforeDiscount, 5.0);
    assert.equal(Object.isFrozen(consent), true);

    assert.throws(() =>
      recordPassengerConsent({
        passengerId: 'rider-1',
        tripId: TRIP_ID,
        agreementVersion: 'v1.0-amman',
        consentRecordedAt: '2026-12-03T09:05:00.000Z',
        explicitlyConsented: false,
        baseFareBeforeDiscount: 5.0,
      }),
    );
  });

  await check('3. Start Trip boarding sequence enforces chime + exact popup targeting (P1 -> P2 -> P3)', () => {
    const s1 = resolveTripStartSequence(1);
    assert.equal(s1.captainChimeEnabled, true);
    assert.equal(s1.deliveryChannel, 'POPUP_MODAL_ONLY');
    assert.deepEqual(s1.popupTargets, []);
    assert.equal(s1.passenger1FareUnchangedOnOwnStart, true);
    assert.equal(s1.showsDiscountedFareFromRoutes, false);

    const s2 = resolveTripStartSequence(2);
    assert.equal(s2.captainChimeEnabled, true);
    assert.equal(s2.deliveryChannel, 'POPUP_MODAL_ONLY');
    assert.deepEqual(s2.popupTargets, ['PASSENGER_1', 'PASSENGER_2']);
    assert.equal(s2.showsDiscountedFareFromRoutes, true);

    const s3 = resolveTripStartSequence(3);
    assert.equal(s3.captainChimeEnabled, true);
    assert.equal(s3.deliveryChannel, 'POPUP_MODAL_ONLY');
    assert.deepEqual(s3.popupTargets, ['PASSENGER_3']);
    assert.equal(s3.showsDiscountedFareFromRoutes, true);
  });

  await check('4. Dropoff continuity preserves remaining riders, master trip, route-based fares, and discount rule', () => {
    const frozen = freezeCaptainPricingSnapshot({
      tripId: TRIP_ID,
      rule: CAPTAIN_RULE_WITH_OPTIONAL_DISCOUNT,
    });
    const legs: ActiveRidePassengerLeg[] = [
      { requestId: 'req-1', passengerId: 'p1', distanceMeters: 10000, durationSeconds: 1200, boarded: true, droppedOff: false },
      { requestId: 'req-2', passengerId: 'p2', distanceMeters: 5000, durationSeconds: 600, boarded: true, droppedOff: false },
      { requestId: 'req-3', passengerId: 'p3', distanceMeters: 8000, durationSeconds: 900, boarded: true, droppedOff: false },
    ];

    // P2 drops off first -> 2 distinct active requests (p1, p3) remain => discount continues, master trip stays active
    const dropP2 = evaluatePassengerDropoffContinuity({
      legs,
      droppingPassengerId: 'p2',
      frozenAgreement: frozen,
      captainConfirmedReadiness: true,
    });
    assert.equal(dropP2.otherPassengersEnded, false);
    assert.equal(dropP2.masterTripRemainsActive, true);
    assert.equal(dropP2.droppedPassengerFare, 2.0); // 2.50 base * 0.80 = 2.00
    assert.equal(dropP2.remainingDistinctActiveRequestsCount, 2);
    assert.equal(dropP2.discountContinuesForRemaining, true);
    assert.equal(dropP2.captainCanReturnAvailable, false);

    // P3 drops off next -> only 1 distinct active request (p1) remains => discount stops for solo remainder
    const legsAfterP2 = legs.map((l) => (l.passengerId === 'p2' ? { ...l, droppedOff: true } : l));
    const dropP3 = evaluatePassengerDropoffContinuity({
      legs: legsAfterP2,
      droppingPassengerId: 'p3',
      frozenAgreement: frozen,
    });
    assert.equal(dropP3.masterTripRemainsActive, true);
    assert.equal(dropP3.remainingDistinctActiveRequestsCount, 1);
    assert.equal(dropP3.discountContinuesForRemaining, false);
    assert.equal(dropP3.captainCanReturnAvailable, false);

    // Final passenger P1 drops off -> captain can return AVAILABLE only with explicit readiness confirmation
    const legsAfterP3 = legsAfterP2.map((l) => (l.passengerId === 'p3' ? { ...l, droppedOff: true } : l));
    const dropP1NoConfirm = evaluatePassengerDropoffContinuity({
      legs: legsAfterP3,
      droppingPassengerId: 'p1',
      frozenAgreement: frozen,
      captainConfirmedReadiness: false,
    });
    assert.equal(dropP1NoConfirm.masterTripRemainsActive, false);
    assert.equal(dropP1NoConfirm.captainCanReturnAvailable, false);

    const dropP1Confirmed = evaluatePassengerDropoffContinuity({
      legs: legsAfterP3,
      droppingPassengerId: 'p1',
      frozenAgreement: frozen,
      captainConfirmedReadiness: true,
    });
    assert.equal(dropP1Confirmed.captainCanReturnAvailable, true);
  });

  await check('5. Vehicle state machine, OFFLINE_PRIVATE_TRIP, disconnect preservation, and operational intake stop', () => {
    // Full lifecycle AVAILABLE -> RESERVED -> ON_TRIP -> COMPLETED -> AVAILABLE
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'AVAILABLE', targetState: 'RESERVED', activeReservationsCount: 1, remainingBoardedPassengers: 0 }).allowed,
      true,
    );
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'RESERVED', targetState: 'ON_TRIP', activeReservationsCount: 1, remainingBoardedPassengers: 1 }).allowed,
      true,
    );
    // Cannot complete while passengers are still on board
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'ON_TRIP', targetState: 'COMPLETED', activeReservationsCount: 1, remainingBoardedPassengers: 1 }).allowed,
      false,
    );
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'ON_TRIP', targetState: 'COMPLETED', activeReservationsCount: 0, remainingBoardedPassengers: 0 }).allowed,
      true,
    );
    // Cannot return AVAILABLE from COMPLETED without readiness confirmation
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'COMPLETED', targetState: 'AVAILABLE', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainConfirmedReadiness: false }).allowed,
      false,
    );
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'COMPLETED', targetState: 'AVAILABLE', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainConfirmedReadiness: true }).allowed,
      true,
    );

    // OFFLINE_PRIVATE_TRIP blocks return until explicitly ended
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'AVAILABLE', targetState: 'OFFLINE_PRIVATE_TRIP', activeReservationsCount: 0, remainingBoardedPassengers: 0 }).allowed,
      true,
    );
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'OFFLINE_PRIVATE_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainExplicitlyEndedPrivateTrip: false }).allowed,
      false,
    );
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'OFFLINE_PRIVATE_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainExplicitlyEndedPrivateTrip: true, captainConfirmedReadiness: false }).allowed,
      false,
    );
    assert.equal(
      evaluateVehicleStateTransition({ currentState: 'OFFLINE_PRIVATE_TRIP', targetState: 'AVAILABLE', activeReservationsCount: 0, remainingBoardedPassengers: 0, captainExplicitlyEndedPrivateTrip: true, captainConfirmedReadiness: true }).allowed,
      true,
    );

    // Network disconnect or timeout NEVER auto-cancels, auto-ends, or returns captain to radar (PEND-CORIDE-02)
    assert.deepEqual(preserveStateOnDisconnectOrTimeout('OFFLINE_PRIVATE_TRIP'), {
      preservedState: 'OFFLINE_PRIVATE_TRIP',
      autoCancelled: false,
      autoCompleted: false,
      autoReturnedToRadar: false,
      requiresOperationalVerification: true,
    });

    // Operational intake stop (CR-CORIDE-02): stops on real conditions without touching confirmed seats or 75% cutoff
    const intakeFull = shouldStopAcceptingNewRequests({
      availableSeats: 0, tripClosedOrEnded: false, hasSafeValidSegment: true,
      captainPausedIntake: false, routeFeasibilitySatisfied: true,
    });
    assert.equal(intakeFull.stopAcceptingNewRequests, true);
    assert.equal(intakeFull.existingReservationsUnaffected, true);
    assert.equal(intakeFull.hardcoded75PercentCutoffApplied, false);
    assert.deepEqual(intakeFull.reasons, ['NO_AVAILABLE_SEATS']);
  });

  await check('6. Scheduled pool 6-72h lifecycle enforces exact 90-60m, 45-30m, zero early captain freeze, and unified 72h purge', () => {
    // Creation entry window strictly 6..72 hours (360..4320 minutes)
    assert.equal(validateScheduledPoolEntryWindow(359), false);
    assert.equal(validateScheduledPoolEntryWindow(360), true);
    assert.equal(validateScheduledPoolEntryWindow(4320), true);
    assert.equal(validateScheduledPoolEntryWindow(4321), false);

    // Stage resolution fixes draft bug: T-300m (5h) remains in POOL_COLLECTION, NOT premature rider confirmation!
    assert.equal(resolveScheduledWindowStage(600), 'POOL_COLLECTION_6_TO_72H');
    assert.equal(resolveScheduledWindowStage(300), 'POOL_COLLECTION_6_TO_72H');
    assert.equal(resolveScheduledWindowStage(90), 'RIDER_CONFIRMATION_90_TO_60M');
    assert.equal(resolveScheduledWindowStage(60), 'RIDER_CONFIRMATION_90_TO_60M');
    assert.equal(resolveScheduledWindowStage(50), 'AWAITING_CAPTAIN_LOCK_WINDOW');
    assert.equal(resolveScheduledWindowStage(45), 'CAPTAIN_LOCK_45_TO_30M');
    assert.equal(resolveScheduledWindowStage(30), 'CAPTAIN_LOCK_45_TO_30M');
    assert.equal(resolveScheduledWindowStage(20), 'READY_FOR_ACTUAL_DEPARTURE');
    assert.equal(resolveScheduledWindowStage(-1), 'OUT_OF_WINDOW');

    // Lifecycle transitions: pool presence never freezes captain early or creates premature booking
    const pooled = evaluateScheduledPoolTransition({ minutesUntilDeparture: 1440, riderConfirmed: false, captainLocked: false });
    assert.equal(pooled.nextPoolStatus, 'POOLED');
    assert.equal(pooled.freezeCaptainEarly, false);
    assert.equal(pooled.createsConfirmedReservationYet, false);
    assert.equal(pooled.subjectTo72hPurge, true);

    // Rider missed 60m cutoff -> expires before captain lock window
    const missedRider = evaluateScheduledPoolTransition({ minutesUntilDeparture: 50, riderConfirmed: false, captainLocked: false });
    assert.equal(missedRider.nextPoolStatus, 'EXPIRED');

    // Rider confirmed -> Captain locks in 45-30m window -> confirmed, pricing deferred until actual departure (<30m)
    const locked = evaluateScheduledPoolTransition({ minutesUntilDeparture: 40, riderConfirmed: true, captainLocked: true });
    assert.equal(locked.nextPoolStatus, 'CONFIRMED');
    assert.equal(locked.createsConfirmedReservationYet, true);
    assert.equal(locked.pricingComputedAtActualDeparture, false);

    const actualDeparture = evaluateScheduledPoolTransition({ minutesUntilDeparture: 15, riderConfirmed: true, captainLocked: true });
    assert.equal(actualDeparture.stage, 'READY_FOR_ACTUAL_DEPARTURE');
    assert.equal(actualDeparture.nextPoolStatus, 'CONFIRMED');
    assert.equal(actualDeparture.pricingComputedAtActualDeparture, true);
  });

  console.log(`\n✅ Co-Ride Sync Phase 4 Acceptance Suite passed (${passed}/${passed}).`);
}

runTests().catch((err) => {
  console.error('❌ Co-Ride Sync Phase 4 Acceptance Suite failed:', err);
  process.exit(1);
});
