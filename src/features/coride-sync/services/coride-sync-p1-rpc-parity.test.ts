import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  CORIDE_RPC_SIGNATURE_MANIFEST,
  createCorideRpcExecutorAdapter,
  handleBoardingActionRequest,
  handleCaptainStateRequest,
  handleCreateTripRequest,
  handleOsrmVerifyRequest,
  handleStatementRequest,
  mapCorideRpcResultToHttpOutcome,
  type CorideRpcFunctionName,
  type CorideSandboxRouteDeps,
} from '../server-contract';
import { computeCorideH3Cell } from './h3-spatial';

const ROOT = process.cwd();
const ENABLED_ENV = { CORIDE_SYNC_ENABLED: 'true', NEXT_PUBLIC_CORIDE_SYNC_ENABLED: 'true' };
const CAPTAIN_UUID = '11111111-1111-4111-8111-111111111111';
const RIDER_UUID = '22222222-2222-4222-8222-222222222222';
const TRIP_UUID = '33333333-3333-4333-8333-333333333333';
const RES_UUID = '44444444-4444-4444-8444-444444444444';
const POOL_UUID = '55555555-5555-4555-8555-555555555555';
const ORIGIN_H3 = computeCorideH3Cell(31.9539, 35.9106);
const DEST_H3 = computeCorideH3Cell(31.995, 35.875);

const PRICING = Object.freeze({
  currencyCode: 'JOD', minorUnitsPerMajor: 1000 as const, perKmRate: 0.4, perMinuteRate: 0.05,
  minimumFare: 1.5, perKmRateMinor: 400, perMinuteRateMinor: 50, minimumFareMinor: 1500,
  shortTripMaxMeters: 3000, optionalShareDiscountPercent: 0, frozenAt: '2026-12-09T10:00:00.000Z',
  agreementVersion: 'coride-v1', captainId: CAPTAIN_UUID,
});

function normSqlType(raw: string): string {
  return raw.toLowerCase().replace(/--[^\n]*/g, '').replace(/\bdefault\b[\s\S]*/i, '').replace(/\s+/g, ' ').trim()
    .replace(/\btimestamp with time zone\b/g, 'timestamptz').replace(/\binteger\b/g, 'int').replace(/\bboolean\b/g, 'bool');
}

function splitSqlArgs(raw: string): string[] {
  const out: string[] = []; let depth = 0; let cur = '';
  for (const ch of raw) {
    if (ch === '(') depth++; else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function extractSqlRpcState(): { latest: Record<string, string[]>; survivingOverloads: Record<string, string[]> } {
  const migDir = path.join(ROOT, 'supabase/migrations');
  const files = fs.readdirSync(migDir).filter((f) => f.includes('coride_sync')).sort();
  const latest: Record<string, string[]> = {};
  const active = new Map<string, Set<string>>();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
    const events: Array<{ pos: number; kind: 'create' | 'drop'; name: string; args: string }> = [];
    const createRe = /create\s+or\s+replace\s+function\s+public\.(coride_[a-z0-9_]+)\s*\(([\s\S]*?)\)\s*returns/gi;
    const dropRe = /drop\s+function\s+if\s+exists\s+public\.(coride_[a-z0-9_]+)\s*\(([\s\S]*?)\)\s*;/gi;
    let m: RegExpExecArray | null;
    while ((m = createRe.exec(sql)) !== null) events.push({ pos: m.index, kind: 'create', name: m[1], args: m[2] });
    while ((m = dropRe.exec(sql)) !== null) events.push({ pos: m.index, kind: 'drop', name: m[1], args: m[2] });
    events.sort((a, b) => a.pos - b.pos);
    for (const ev of events) {
      const parts = splitSqlArgs(ev.args.replace(/--[^\n]*/g, '')).map((s) => s.trim()).filter(Boolean);
      if (!active.has(ev.name)) active.set(ev.name, new Set());
      if (ev.kind === 'create') {
        latest[ev.name] = parts.map((s) => s.split(/\s+/)[0]);
        const sig = parts.map((p) => normSqlType(p.replace(/\bdefault\b[\s\S]*/i, '').trim().split(/\s+/).slice(1).join(' '))).join(', ');
        active.get(ev.name)!.add(sig);
      } else {
        const sig = parts.map((p) => normSqlType(p)).join(', ');
        active.get(ev.name)!.delete(sig);
      }
    }
  }
  const survivingOverloads: Record<string, string[]> = {};
  for (const [k, v] of active.entries()) survivingOverloads[k] = [...v];
  return { latest, survivingOverloads };
}

function makeDeps(role: string, userId: string, overrides?: Partial<CorideSandboxRouteDeps>): CorideSandboxRouteDeps {
  return {
    env: ENABLED_ENV, nowMs: Date.parse('2026-12-09T12:15:00.000Z'),
    getClientIp: () => '198.51.100.10',
    consumeRateLimit: () => ({ allowed: true, retryAfterSeconds: 0 }),
    verifyUser: async () => ({ status: 'ok', user: { id: userId, role } }),
    isBlockedPair: async () => false,
    resolveTripCaptainId: async () => CAPTAIN_UUID,
    resolveTripMatchState: async () => ({ captainId: CAPTAIN_UUID, passengerSeatCapacity: 4, availablePassengerSeats: 3 }),
    liveDbBound: true, ...overrides,
  };
}

test('P1-1: Automated SQL <=> TS parity & zero multi-overload survival across all 17 RPCs in migrations init..b21', () => {
  const { latest: sqlSigs, survivingOverloads } = extractSqlRpcState();
  const entries = Object.entries(CORIDE_RPC_SIGNATURE_MANIFEST) as Array<[CorideRpcFunctionName, readonly string[]]>;
  assert.equal(entries.length, 17);
  for (const [fnName, expectedParams] of entries) {
    assert.ok(sqlSigs[fnName], `Missing SQL function public.${fnName} in migrations`);
    assert.deepEqual(sqlSigs[fnName], [...expectedParams], `SQL <=> TS parameter mismatch for public.${fnName}`);
    assert.equal(survivingOverloads[fnName]?.length, 1, `Expected exactly 1 surviving overload for public.${fnName}`);
  }
  for (const [fnName, sigs] of Object.entries(survivingOverloads)) {
    assert.ok(sigs.length <= 1, `Duplicate SQL overload survived for public.${fnName}: ${sigs.join(' | ')}`);
  }
  assert.equal(survivingOverloads.coride_upsert_leg_atomic?.length ?? 0, 0);
  assert.equal(survivingOverloads.coride_manual_join_atomic?.length ?? 0, 0);
});

test('P1-2: All 17 SQL adapter methods emit exact RPC keys, HTTP statuses, and leak 0 DB internals', async () => {
  const calls: Array<{ fnName: string; params: Record<string, unknown> }> = [];
  const adapter = createCorideRpcExecutorAdapter({
    workerId: 'worker-coride-p1',
    callRpc: async (fnName, params) => { calls.push({ fnName, params }); return { data: { ok: true, fnName }, error: null }; },
  });

  assert.equal((await adapter.createTrip({
    captainId: CAPTAIN_UUID, originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.875,
    originH3: ORIGIN_H3, destinationH3: DEST_H3, corridorH3Cells: [ORIGIN_H3, DEST_H3], polyline: '_p~iF~ps|U_ulLnnqC',
    routeSource: 'OSRM', routeVersion: 'osrm-v1', distanceMeters: 6200, durationSeconds: 640, headingDegrees: 45,
    passengerSeatCapacity: 4, pricingSnapshot: PRICING, sharedDiscountMatrix: {}, isPrivateOffplatform: false, idempotencyKey: 'idem-create-trip-1',
  })).status, 201);
  assert.equal((await adapter.transitionTripStatus({ tripId: TRIP_UUID, captainId: CAPTAIN_UUID, targetStatus: 'ACTIVE', idempotencyKey: 'idem-tr-1' })).status, 200);
  assert.equal((await adapter.boardPassenger({
    tripId: TRIP_UUID, reservationId: RES_UUID, captainId: CAPTAIN_UUID, pickupLat: 31.9539, pickupLng: 35.9106,
    dropoffLat: 31.995, dropoffLng: 35.875, legDistanceMeters: 5000, legDurationSeconds: 500, boardedAt: '2026-12-09T12:00:00.000Z', idempotencyKey: 'idem-bd-1',
  })).status, 200);
  assert.equal((await adapter.dropoffPassenger({
    tripId: TRIP_UUID, reservationId: RES_UUID, captainId: CAPTAIN_UUID, soloDistanceMeters: 2000, sharedDistanceMeters: 3000,
    soloDurationSeconds: 200, sharedDurationSeconds: 300, appliedDiscountPercent: 0, enforceFirstPassengerUntilLast: true, completedAt: '2026-12-09T12:10:00.000Z', idempotencyKey: 'idem-do-1',
  })).status, 200);
  assert.equal((await adapter.upsertLegStatement({
    tripId: TRIP_UUID, reservationId: RES_UUID, passengerId: RIDER_UUID, captainId: CAPTAIN_UUID, pickupOrder: 1, dropoffOrder: 1,
    pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 31.995, dropoffLng: 35.875, soloDistanceMeters: 2000, sharedDistanceMeters: 3000,
    soloDurationSeconds: 200, sharedDurationSeconds: 300, appliedDiscountPercent: 0, tripStartedAt: '2026-12-09T12:00:00.000Z', tripCompletedAt: '2026-12-09T12:10:00.000Z', idempotencyKey: 'idem-st-1',
  })).status, 200);
  assert.equal((await adapter.matchCandidates({ tripId: TRIP_UUID, captainId: CAPTAIN_UUID, maxCount: 4 })).status, 200);
  assert.equal((await adapter.reserveSeat({
    tripId: TRIP_UUID, passengerId: RIDER_UUID, seatsRequested: 1, consentSnapshot: { agreementVersion: 'v1' }, idempotencyKey: 'idem-res-1',
  })).status, 201);
  assert.equal((await adapter.releaseSeat({ reservationId: RES_UUID, actorId: RIDER_UUID, targetStage: 'CANCELLED', idempotencyKey: 'idem-rel-1' })).status, 200);
  assert.equal((await adapter.manualShortTripJoin({
    tripId: TRIP_UUID, captainId: CAPTAIN_UUID, passengerId: RIDER_UUID, passengerRequestId: 'req-mj-1',
    passengerLat: 31.9539, passengerLng: 35.9106, passengerH3: ORIGIN_H3, distanceToMasterCorridorMeters: 80,
    directionAlignedWithoutReverse: true, passengerConsentRecorded: true, captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-09T12:05:00.000Z', idempotencyKey: 'idem-mj-1',
  })).status, 200);
  assert.equal((await adapter.setCaptainState({
    captainId: CAPTAIN_UUID, action: 'TRANSITION_STATE', currentState: 'COMPLETED', targetState: 'AVAILABLE', captainConfirmedReadiness: true, idempotencyKey: 'idem-cs-1',
  })).status, 200);
  assert.equal((await adapter.recordTripEndTimer({
    captainId: CAPTAIN_UUID, tripId: TRIP_UUID, passengerRequestId: 'req-tm-1', plannedEndAt: '2026-12-09T12:00:00.000Z',
    hasRecordedEnd: false, elapsedMinutes: 15, chimeTriggered: true, popupShown: true, idempotencyKey: 'idem-tm-1',
  })).status, 200);
  assert.equal((await adapter.enqueueScheduledPool({
    requesterId: RIDER_UUID, desiredDepartureAt: '2026-12-10T12:00:00.000Z', originLat: 31.9539, originLng: 35.9106,
    destinationLat: 31.995, destinationLng: 35.875, originH3: ORIGIN_H3, destinationH3: DEST_H3, requestedSeats: 1, idempotencyKey: 'idem-sp-1',
  })).status, 201);
  assert.equal((await adapter.confirmScheduledRider({ poolId: POOL_UUID, requesterId: RIDER_UUID, idempotencyKey: 'idem-cr-1' })).status, 200);
  assert.equal((await adapter.lockScheduledCaptain({ poolId: POOL_UUID, captainId: CAPTAIN_UUID, tripId: TRIP_UUID, reservationId: RES_UUID, idempotencyKey: 'idem-lc-1' })).status, 200);
  assert.equal((await adapter.cancelScheduledPool({ poolId: POOL_UUID, actorId: RIDER_UUID, idempotencyKey: 'idem-cp-1' })).status, 200);
  assert.equal((await adapter.advanceScheduledReminders({ actorId: CAPTAIN_UUID, batchLimit: 25, idempotencyKey: 'idem-ar-1' })).status, 200);
  assert.equal((await adapter.getParticipantStatement({ actorId: RIDER_UUID, actorRole: 'RIDER', tripId: TRIP_UUID, limit: 10 })).status, 200);

  assert.equal(calls.length, 17);
  for (const call of calls) {
    assert.deepEqual(Object.keys(call.params), [...CORIDE_RPC_SIGNATURE_MANIFEST[call.fnName as CorideRpcFunctionName]], `Key mismatch for ${call.fnName}`);
  }

  assert.equal(mapCorideRpcResultToHttpOutcome({ data: { ok: true, idempotent_replay: true }, error: null }, { createdOnSuccess: true }).status, 200);
  assert.equal(mapCorideRpcResultToHttpOutcome({ data: { ok: false, code: 'UNAUTHORIZED_CAPTAIN' }, error: null }).status, 403);
  assert.equal(mapCorideRpcResultToHttpOutcome({ data: { ok: false, code: 'TRIP_NOT_FOUND' }, error: null }).status, 404);
  assert.equal(mapCorideRpcResultToHttpOutcome({ data: { ok: false, code: 'INSUFFICIENT_SEATS' }, error: null }).status, 409);
  assert.equal(mapCorideRpcResultToHttpOutcome({ data: { ok: false, code: 'INVALID_INPUT' }, error: null }).status, 400);
  const leaked = mapCorideRpcResultToHttpOutcome({ data: null, error: { message: 'secret postgres stack trace' } });
  assert.equal(leaked.status, 503);
  assert.equal(leaked.body.reason, 'LIVE_RPC_TRANSPORT_ERROR');
  assert.doesNotMatch(JSON.stringify(leaked.body), /secret postgres/i);

  const throwing = createCorideRpcExecutorAdapter({ callRpc: async () => { throw new Error('raw connection string'); } });
  const thrown = await throwing.confirmScheduledRider({ poolId: POOL_UUID, requesterId: RIDER_UUID, idempotencyKey: 'idem-err-1' });
  assert.equal(thrown.status, 503);
  assert.doesNotMatch(JSON.stringify(thrown.body), /connection string/i);
});

test('P1-3: End-to-end handlers forward actorRole, readiness, private-trip-end, and computed timer metrics into SQL RPCs', async () => {
  const captured: Array<{ fnName: string; params: Record<string, unknown> }> = [];
  const liveExecutor = createCorideRpcExecutorAdapter({
    callRpc: async (fnName, params) => { captured.push({ fnName, params }); return { data: { ok: true, trip_id: TRIP_UUID }, error: null }; },
  });

  const stmtOut = await handleStatementRequest(
    new Request(`http://localhost/api/coride-sync/statement?tripId=${TRIP_UUID}&limit=5`, { method: 'GET' }),
    makeDeps('CAPTAIN', CAPTAIN_UUID, { liveExecutor }),
  );
  assert.equal(stmtOut.status, 200);
  assert.equal(captured[0].fnName, 'coride_get_participant_statement_atomic');
  assert.equal(captured[0].params.p_actor_role, 'CAPTAIN');

  const recOut = await handleCaptainStateRequest(
    new Request('http://localhost/api/coride-sync/captain-state', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-recover-p1-0001' },
      body: JSON.stringify({
        action: 'RECOVER_OFFLINE_PRIVATE_TRIP', currentState: 'OFFLINE_PRIVATE_TRIP',
        recoveryConfirmation: 'COMPLETED_OR_ENDED', captainConfirmedReadiness: true, activeReservationsCount: 0, remainingBoardedPassengers: 0,
      }),
    }),
    makeDeps('CAPTAIN', CAPTAIN_UUID, { liveExecutor }),
  );
  assert.equal(recOut.status, 200);
  assert.equal(captured[1].params.p_target_state, 'AVAILABLE');
  assert.equal(captured[1].params.p_captain_confirmed_readiness, true);
  assert.equal(captured[1].params.p_captain_ended_private_trip, true);

  const timerOut = await handleCaptainStateRequest(
    new Request('http://localhost/api/coride-sync/captain-state', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-timer-p1-0002' },
      body: JSON.stringify({
        action: 'TRIP_END_10M_TIMER_CHECK', tripId: TRIP_UUID, passengerRequestId: 'req-end-1',
        plannedEndAt: '2026-12-09T12:00:00.000Z', hasRecordedEnd: false,
      }),
    }),
    makeDeps('CAPTAIN', CAPTAIN_UUID, { liveExecutor }),
  );
  assert.equal(timerOut.status, 200);
  assert.equal(captured[2].params.p_elapsed_minutes, 15);
  assert.equal(captured[2].params.p_chime_triggered, true);
  assert.equal(captured[2].params.p_popup_shown, true);

  const tripOut = await handleCreateTripRequest(
    new Request('http://localhost/api/coride-sync/trips', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-trip-p1-0003' },
      body: JSON.stringify({
        originLat: 31.9539, originLng: 35.9106, destinationLat: 31.995, destinationLng: 35.875,
        originH3: ORIGIN_H3, destinationH3: DEST_H3, corridorH3Cells: [ORIGIN_H3, DEST_H3],
        polyline: '_p~iF~ps|U_ulLnnqC', routeSource: 'OSRM', routeVersion: 'v1', distanceMeters: 6200,
        durationSeconds: 640, headingDegrees: 45, passengerSeatCapacity: 4, pricingSnapshot: PRICING,
        sharedDiscountMatrix: {}, isPrivateOffplatform: false,
      }),
    }),
    makeDeps('CAPTAIN', CAPTAIN_UUID, { liveExecutor }),
  );
  assert.equal(tripOut.status, 201);
  assert.equal(captured[3].fnName, 'coride_create_trip_atomic');

  const legOut = await handleBoardingActionRequest(
    new Request('http://localhost/api/coride-sync/boarding', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-leg-p1-0004' },
      body: JSON.stringify({
        action: 'UPSERT_LEG_STATEMENT', tripId: TRIP_UUID, reservationId: RES_UUID, passengerId: RIDER_UUID,
        pickupOrder: 1, dropoffOrder: 2, pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 31.995, dropoffLng: 35.875,
        soloDistanceMeters: 2000, sharedDistanceMeters: 3000, soloDurationSeconds: 200, sharedDurationSeconds: 300,
        appliedDiscountPercent: 0, tripStartedAt: '2026-12-09T12:00:00.000Z', tripCompletedAt: '2026-12-09T12:10:00.000Z',
      }),
    }),
    makeDeps('CAPTAIN', CAPTAIN_UUID, { liveExecutor }),
  );
  assert.equal(legOut.status, 200);
  assert.equal(captured[4].fnName, 'coride_upsert_leg_statement_atomic');
  assert.equal(captured[4].params.p_captain_id, CAPTAIN_UUID);
});

test('P1-4: verifyOsrmRoute fails closed when unbound (503) and enforces autoAcceptAllowed=false & llmUsed=false when bound', async () => {
  const unbound = createCorideRpcExecutorAdapter({ callRpc: async () => ({ data: { ok: true }, error: null }) });
  const unboundOut = await handleOsrmVerifyRequest(
    new Request('http://localhost/api/coride-sync/osrm/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tripId: TRIP_UUID, candidateId: 'cand-1', pickupLat: 31.9539, pickupLng: 35.9106,
        dropoffLat: 31.995, dropoffLng: 35.875, pickupH3: ORIGIN_H3, dropoffH3: DEST_H3, requestedSeats: 1,
      }),
    }),
    makeDeps('CAPTAIN', CAPTAIN_UUID, { liveExecutor: unbound }),
  );
  assert.equal(unboundOut.status, 503);
  assert.equal(unboundOut.body.reason, 'OSRM_ADAPTER_UNBOUND');
  assert.equal(unboundOut.body.autoAcceptAllowed, false);

  const spoofed = createCorideRpcExecutorAdapter({
    callRpc: async () => ({ data: { ok: true }, error: null }),
    osrmVerifier: async () => ({ status: 200, body: { ok: true, verified: true, autoAcceptAllowed: true, llmUsed: true } }),
  });
  const verifiedOut = await spoofed.verifyOsrmRoute({
    tripId: TRIP_UUID, captainId: CAPTAIN_UUID, candidateId: 'cand-1',
    pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 31.995, dropoffLng: 35.875,
    pickupH3: ORIGIN_H3, dropoffH3: DEST_H3, requestedSeats: 1,
  });
  assert.equal(verifiedOut.status, 200);
  assert.equal(verifiedOut.body.autoAcceptAllowed, false);
  assert.equal(verifiedOut.body.llmUsed, false);

  const configured = createCorideRpcExecutorAdapter({
    callRpc: async () => ({ data: { ok: true }, error: null }),
    osrmConfig: {
      baseUrl: 'https://osrm.binkom.jo', allowedHosts: ['osrm.binkom.jo'],
      fetchImpl: async () => new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 6100, duration: 600, geometry: '_p~iF~ps|U_ulLnnqC' }] }), { status: 200 }),
    },
  });
  const cfgOut = await configured.verifyOsrmRoute({
    tripId: TRIP_UUID, captainId: CAPTAIN_UUID, candidateId: 'cand-2',
    pickupLat: 31.9539, pickupLng: 35.9106, dropoffLat: 31.995, dropoffLng: 35.875,
    pickupH3: ORIGIN_H3, dropoffH3: DEST_H3, requestedSeats: 1,
  });
  assert.equal(cfgOut.status, 200);
  assert.equal(cfgOut.body.verified, true);
  assert.equal(cfgOut.body.autoAcceptAllowed, false);
});

test('P1-5: Zero supabase-admin or @supabase/* coupling in adapter, server-contract, and browser-safe contract', () => {
  const adapterSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/services/coride-rpc-executor-adapter.ts'), 'utf8');
  const serverContractSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/server-contract.ts'), 'utf8');
  const browserContractSrc = fs.readFileSync(path.join(ROOT, 'src/features/coride-sync/contract.ts'), 'utf8');
  for (const src of [adapterSrc, serverContractSrc, browserContractSrc]) {
    assert.doesNotMatch(src, /supabase-admin|@supabase\//i);
    assert.doesNotMatch(src, /@google\/genai|openai|anthropic/i);
  }
  assert.doesNotMatch(browserContractSrc, /coride-rpc-executor-adapter/);
});
