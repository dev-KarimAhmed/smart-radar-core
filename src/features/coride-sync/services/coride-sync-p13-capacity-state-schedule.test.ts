import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CaptainVehicleStateAndTimerCard,
  ScheduledSyncWindowCard,
  TripModeSelectorModal,
  buildScheduledReminderWindowRpcPayload,
  buildTripEndTimerAuditRpcPayload,
} from '../contract';
import {
  SemiVirtualCorideStore,
  evaluateDueScheduledPoolReminderBatch,
  handleCaptainStateRequest,
  handleScheduledPoolActionRequest,
  type CorideSandboxRouteDeps,
} from '../server-contract';

const OPEN_FLAGS = { clientFlag: 'true', serverFlag: 'true' } as const;
const OPEN_ENV = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };
const CAPTAIN_ID = '00000000-0000-4000-8000-000000000201';
const RIDER_ID = '00000000-0000-4000-8000-000000000301';
const TRIP_ID = '00000000-0000-4000-8000-000000000101';
const POOL_ID = '00000000-0000-4000-8000-000000000401';
const RESERVATION_ID = '00000000-0000-4000-8000-000000000501';

function makeDeps(role: 'captain' | 'rider' | 'admin', nowMs = Date.parse('2026-12-08T12:00:00.000Z')): CorideSandboxRouteDeps {
  return {
    env: OPEN_ENV,
    nowMs,
    getClientIp: () => '127.0.0.1',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({
      status: 'ok',
      user: { id: role === 'captain' ? CAPTAIN_ID : RIDER_ID, role },
    }),
  };
}

function makeReq(url: string, method: string, body: Record<string, unknown>, idempotencyKey = 'idem-p13-cap-state-0001'): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
    body: JSON.stringify(body),
  });
}

test('V9-A: TripModeSelectorModal computes cumulative remaining seats & keeps 75% cutoff cancelled', () => {
  const htmlOpen = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: false,
      totalVehicleSeatCapacity: 4,
      reservedAllocations: [{ requestId: 'req-r1', requestedSeats: 2 }],
      requestedSeats: 2,
      onSelectMode: () => {},
    }),
  );
  assert.match(htmlOpen, /المقاعد المتبقية المتاحة: 2 من 4/);
  assert.match(htmlOpen, /إغلاق 75% الآلي ملغى/);

  const htmlHiddenByDefault = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: false,
      totalVehicleSeatCapacity: 4,
      reservedAllocations: [
        { requestId: 'req-r1', requestedSeats: 2 },
        { requestId: 'req-r2', requestedSeats: 2 },
      ],
      requestedSeats: 1,
      onSelectMode: () => {},
    }),
  );
  assert.equal(htmlHiddenByDefault, '');

  const htmlFullNotice = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: false,
      totalVehicleSeatCapacity: 4,
      reservedAllocations: [
        { requestId: 'req-r1', requestedSeats: 2 },
        { requestId: 'req-r2', requestedSeats: 2 },
      ],
      requestedSeats: 1,
      showFullCapacityNotice: true,
      onSelectMode: () => {},
    }),
  );
  assert.match(htmlFullNotice, /تم إغلاق استقبال طلبات المزامنة الجديدة/);
  assert.match(htmlFullNotice, /المقاعد المتبقية التراكمية: 0/);
});

test('V9-D: CaptainVehicleStateAndTimerCard is Dual Fail-Closed, shows OFFLINE_PRIVATE_TRIP recovery & 10m popup', () => {
  const closed = renderToStaticMarkup(
    React.createElement(CaptainVehicleStateAndTimerCard, {
      clientFlag: 'false',
      serverFlag: 'true',
      currentState: 'OFFLINE_PRIVATE_TRIP',
    }),
  );
  assert.equal(closed, '');

  const recoveryHtml = renderToStaticMarkup(
    React.createElement(CaptainVehicleStateAndTimerCard, {
      ...OPEN_FLAGS,
      currentState: 'OFFLINE_PRIVATE_TRIP',
      activeReservationsCount: 0,
      remainingBoardedPassengers: 0,
    }),
  );
  assert.match(recoveryHtml, /تأكيد حالة الرحلة الخاصة بعد العودة للاتصال/);
  assert.match(recoveryHtml, /ما زالت جارية — الإبقاء معزولاً/);

  const timerHtml = renderToStaticMarkup(
    React.createElement(CaptainVehicleStateAndTimerCard, {
      ...OPEN_FLAGS,
      currentState: 'ON_TRIP',
      activeTripId: TRIP_ID,
      activePassengerRequestId: 'req-p1',
      plannedEndAt: '2026-12-08T11:45:00.000Z',
      nowMs: Date.parse('2026-12-08T11:56:00.000Z'),
      otherActivePassengersCount: 2,
    }),
  );
  assert.match(timerHtml, /جرس التنبيه: انقضت 10 دقائق/);
  assert.match(timerHtml, /إنهاء رحلة هذا الراكب فقط/);
  assert.match(timerHtml, /الاستمرار دون إنهاء/);
});

test('V9-C & V9-E: POST /api/coride-sync/captain-state handler enforces transitions, recovery, and 10m timer', async () => {
  const blocked = await handleCaptainStateRequest(
    makeReq('http://localhost/api/coride-sync/captain-state', 'POST', {
      action: 'TRANSITION_STATE',
      currentState: 'ON_TRIP',
      targetState: 'AVAILABLE',
      activeReservationsCount: 1,
      remainingBoardedPassengers: 1,
    }),
    makeDeps('captain'),
  );
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.reason, 'MUST_DROP_OFF_ALL_PASSENGERS_FIRST');

  const recoveryBlocked = await handleCaptainStateRequest(
    makeReq('http://localhost/api/coride-sync/captain-state', 'POST', {
      action: 'RECOVER_OFFLINE_PRIVATE_TRIP',
      currentState: 'OFFLINE_PRIVATE_TRIP',
      recoveryConfirmation: 'COMPLETED_OR_ENDED',
      captainConfirmedReadiness: false,
    }),
    makeDeps('captain'),
  );
  assert.equal(recoveryBlocked.status, 409);

  const recoveryReady = await handleCaptainStateRequest(
    makeReq('http://localhost/api/coride-sync/captain-state', 'POST', {
      action: 'RECOVER_OFFLINE_PRIVATE_TRIP',
      currentState: 'OFFLINE_PRIVATE_TRIP',
      recoveryConfirmation: 'COMPLETED_OR_ENDED',
      captainConfirmedReadiness: true,
    }),
    makeDeps('captain'),
  );
  assert.equal(recoveryReady.status, 501);
  assert.equal(recoveryReady.body.targetRpc, 'public.coride_set_captain_state_atomic');

  const timerCheck = await handleCaptainStateRequest(
    makeReq('http://localhost/api/coride-sync/captain-state', 'POST', {
      action: 'TRIP_END_10M_TIMER_CHECK',
      tripId: TRIP_ID,
      passengerRequestId: 'req-p1',
      plannedEndAt: '2026-12-08T11:45:00.000Z',
      tripStillActive: true,
      otherActivePassengersCount: 1,
    }),
    makeDeps('captain', Date.parse('2026-12-08T12:00:00.000Z')),
  );
  assert.equal(timerCheck.status, 501);
  assert.equal(timerCheck.body.targetRpc, 'public.coride_record_trip_end_timer_audit_atomic');
  assert.equal((timerCheck.body.timerDecision as { showEndTripPopup: boolean }).showEndTripPopup, true);
});

test('V9-F & V9-G: PATCH /api/coride-sync/scheduled-pool & in-app reminder gate enforce 6-72h, 90-60m & 45-30m', async () => {
  const earlyConfirm = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'CONFIRM_RIDER',
      poolId: POOL_ID,
      minutesUntilDeparture: 180,
    }),
    makeDeps('rider'),
  );
  assert.equal(earlyConfirm.status, 409);
  assert.equal(earlyConfirm.body.reason, 'OUTSIDE_RIDER_CONFIRM_WINDOW_90_60M');

  const okConfirm = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'CONFIRM_RIDER',
      poolId: POOL_ID,
      minutesUntilDeparture: 75,
    }),
    makeDeps('rider'),
  );
  assert.equal(okConfirm.status, 501);
  assert.equal(okConfirm.body.targetRpc, 'public.coride_confirm_scheduled_rider_atomic');
  assert.equal(okConfirm.body.deliveryChannel, 'IN_APP_ONLY');

  const lockWithoutRider = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'LOCK_CAPTAIN',
      poolId: POOL_ID,
      tripId: TRIP_ID,
      reservationId: RESERVATION_ID,
      minutesUntilDeparture: 40,
      riderConfirmed: false,
    }),
    makeDeps('captain'),
  );
  assert.equal(lockWithoutRider.status, 409);
  assert.equal(lockWithoutRider.body.reason, 'RIDER_NOT_CONFIRMED_YET');

  const lockOk = await handleScheduledPoolActionRequest(
    makeReq('http://localhost/api/coride-sync/scheduled-pool', 'PATCH', {
      action: 'LOCK_CAPTAIN',
      poolId: POOL_ID,
      tripId: TRIP_ID,
      reservationId: RESERVATION_ID,
      minutesUntilDeparture: 40,
      riderConfirmed: true,
    }),
    makeDeps('captain'),
  );
  assert.equal(lockOk.status, 501);
  assert.equal(lockOk.body.targetRpc, 'public.coride_lock_scheduled_captain_atomic');

  const store = new SemiVirtualCorideStore();
  const baseNow = Date.parse('2026-12-08T00:00:00.000Z');
  const pooled = store.enqueueScheduledPool({
    requesterId: RIDER_ID,
    desiredDepartureAt: new Date(baseNow + 12 * 3_600_000).toISOString(),
    originLat: 31.9539,
    originLng: 35.9106,
    destinationLat: 32.012,
    destinationLng: 35.875,
    requestedSeats: 1,
    nowMs: baseNow,
  });

  const at75m = evaluateDueScheduledPoolReminderBatch([pooled], baseNow + 12 * 3_600_000 - 75 * 60_000);
  assert.equal(at75m.reminders.length, 1);
  assert.equal(at75m.reminders[0].reminderGate, 'RIDER_CONFIRM_90_60M');
  assert.equal(at75m.reminders[0].externalNotificationCostMinor, 0);

  const confirmedRec = { ...at75m.updatedRecords[0], riderConfirmedAt: new Date(baseNow + 12 * 3_600_000 - 70 * 60_000).toISOString() };
  const at40m = evaluateDueScheduledPoolReminderBatch([confirmedRec], baseNow + 12 * 3_600_000 - 40 * 60_000);
  assert.equal(at40m.reminders.length, 1);
  assert.equal(at40m.reminders[0].reminderGate, 'CAPTAIN_LOCK_45_30M');

  const cardHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      ...OPEN_FLAGS,
      minutesUntilDeparture: 75,
      riderConfirmed: false,
      captainLocked: false,
    }),
  );
  assert.match(cardHtml, /تذكير داخلي \(90–60 دقيقة\)/);

  const remRpc = buildScheduledReminderWindowRpcPayload({ workerId: 'worker-1', batchLimit: 10 });
  assert.equal(remRpc.targetRpc, 'public.coride_advance_scheduled_reminder_window_atomic');
  assert.equal(remRpc.externalNotificationCostMinor, 0);

  const timerRpc = buildTripEndTimerAuditRpcPayload({
    captainId: CAPTAIN_ID, tripId: TRIP_ID, passengerRequestId: 'req-p1',
    elapsedMinutes: 10.2, chimeTriggered: true, popupShown: true,
  });
  assert.equal(timerRpc.targetRpc, 'public.coride_record_trip_end_timer_audit_atomic');
  assert.equal(timerRpc.silentForcedTermination, false);
});
