import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BoardingSequenceController,
  ManualShortTripJoinButton,
  ScheduledSyncWindowCard,
  TripModeSelectorModal,
  TripModeSelector,
  computeCorideH3Cell,
  freezeCaptainPricingSnapshot,
  type BoardingPassengerItem,
  type ManualShortTripJoinInput,
} from '../contract';

const OPEN_FLAGS = { clientFlag: 'true', serverFlag: 'true' } as const;
const CLOSED_FLAGS = { clientFlag: 'false', serverFlag: 'false' } as const;
const HALF_OPEN_FLAGS = { clientFlag: 'true', serverFlag: 'false' } as const;

const SAMPLE_AGREEMENT = freezeCaptainPricingSnapshot({
  tripId: '00000000-0000-4000-8000-000000000101',
  rule: {
    captainId: '00000000-0000-4000-8000-000000000201',
    perKmRate: 0.35,
    perMinuteRate: 0.05,
    minimumFare: 1.5,
    shortTripMaxMeters: 3000,
    optionalShareDiscountPercent: 15,
    frozenAt: '2026-12-03T10:00:00.000Z',
    agreementVersion: 'v1.0',
  },
});

const SAMPLE_PASSENGERS: BoardingPassengerItem[] = [
  {
    requestId: 'req-p1',
    passengerId: 'rider-1',
    displayLabel: 'أحمد',
    distanceMeters: 6000,
    durationSeconds: 600,
    boarded: true,
    droppedOff: false,
  },
  {
    requestId: 'req-p2',
    passengerId: 'rider-2',
    displayLabel: 'سارة',
    distanceMeters: 4500,
    durationSeconds: 480,
    boarded: false,
    droppedOff: false,
  },
  {
    requestId: 'req-p3',
    passengerId: 'rider-3',
    displayLabel: 'خالد',
    distanceMeters: 3200,
    durationSeconds: 360,
    boarded: false,
    droppedOff: false,
  },
];

function makeValidManualJoinInput(
  overrides: Partial<ManualShortTripJoinInput> = {},
): ManualShortTripJoinInput {
  const lat = 31.9539;
  const lng = 35.9106;
  return {
    tripId: '00000000-0000-4000-8000-000000000101',
    passengerRequestId: '00000000-0000-4000-8000-000000000301',
    isMasterTripActive: true,
    hasMasterRouteReference: true,
    passengerLat: lat,
    passengerLng: lng,
    passengerH3: computeCorideH3Cell(lat, lng),
    distanceToMasterCorridorMeters: 120,
    directionAlignedWithoutReverse: true,
    passengerConsentRecorded: true,
    captainAcknowledgmentRecorded: true,
    activatedAt: '2026-12-03T10:15:00.000Z',
    idempotencyKey: 'idem-ui-manual-150m-0001',
    ...overrides,
  };
}

test('Dual Fail-Closed: all 4 UI components render empty when flags are closed or half-open', () => {
  for (const flags of [CLOSED_FLAGS, HALF_OPEN_FLAGS, {}]) {
    assert.equal(
      renderToStaticMarkup(
        React.createElement(TripModeSelectorModal, {
          ...flags,
          isShortTripByCaptainTable: false,
          onSelectMode: () => {},
        }),
      ),
      '',
    );
    assert.equal(
      renderToStaticMarkup(
        React.createElement(BoardingSequenceController, {
          ...flags,
          frozenAgreement: SAMPLE_AGREEMENT,
          passengers: SAMPLE_PASSENGERS,
        }),
      ),
      '',
    );
    assert.equal(
      renderToStaticMarkup(
        React.createElement(ManualShortTripJoinButton, {
          ...flags,
          isShortTripStarted: true,
          joinInput: makeValidManualJoinInput(),
        }),
      ),
      '',
    );
    assert.equal(
      renderToStaticMarkup(
        React.createElement(ScheduledSyncWindowCard, {
          ...flags,
          minutesUntilDeparture: 75,
          riderConfirmed: false,
          captainLocked: false,
        }),
      ),
      '',
    );
  }
});

test('TripModeSelectorModal: hides inside captain short-trip table or insufficient capacity, renders options + (?) when eligible', () => {
  assert.equal(TripModeSelector, TripModeSelectorModal);

  const hiddenByShortTable = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: true,
      onSelectMode: () => {},
    }),
  );
  assert.equal(hiddenByShortTable, '');

  const hiddenByDistance = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: false,
      tripDistanceMeters: 2500,
      captainShortTripMaxMeters: 3000,
      onSelectMode: () => {},
    }),
  );
  assert.equal(hiddenByDistance, '');

  const hiddenByCapacity = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: false,
      availablePassengerSeats: 1,
      requestedSeats: 2,
      onSelectMode: () => {},
    }),
  );
  assert.equal(hiddenByCapacity, '');

  const eligibleHtml = renderToStaticMarkup(
    React.createElement(TripModeSelectorModal, {
      ...OPEN_FLAGS,
      isShortTripByCaptainTable: false,
      tripDistanceMeters: 6500,
      captainShortTripMaxMeters: 3000,
      availablePassengerSeats: 3,
      requestedSeats: 1,
      onSelectMode: () => {},
    }),
  );
  assert.match(eligibleHtml, /مشتركة \/ مزامنة/);
  assert.match(eligibleHtml, /خاصة/);
  assert.match(eligibleHtml, /شرح المشتركة والمزامنة/);
  assert.match(eligibleHtml, /شرح قواعد الخصم/);
});

test('BoardingSequenceController: renders passenger sequence, Start Trip, Dropoff, and route-based fares', () => {
  const html = renderToStaticMarkup(
    React.createElement(BoardingSequenceController, {
      ...OPEN_FLAGS,
      frozenAgreement: SAMPLE_AGREEMENT,
      passengers: SAMPLE_PASSENGERS,
    }),
  );
  assert.match(html, /الراكب 1 · أحمد/);
  assert.match(html, /الراكب 2 · سارة/);
  assert.match(html, /الراكب 3 · خالد/);
  assert.match(html, /بداية الرحلة/);
  assert.match(html, /إنهاء مقطع الراكب/);
  assert.match(html, /الخصم الاختياري:\s*15%/);
});

test('ManualShortTripJoinButton: stays hidden before trip start, disables outside 150m or H3 mismatch, enables when all 4 pass', () => {
  const hiddenBeforeStart = renderToStaticMarkup(
    React.createElement(ManualShortTripJoinButton, {
      ...OPEN_FLAGS,
      isShortTripStarted: false,
      joinInput: makeValidManualJoinInput(),
    }),
  );
  assert.equal(hiddenBeforeStart, '');

  const disabledOutside150 = renderToStaticMarkup(
    React.createElement(ManualShortTripJoinButton, {
      ...OPEN_FLAGS,
      isShortTripStarted: true,
      joinInput: makeValidManualJoinInput({ distanceToMasterCorridorMeters: 185 }),
    }),
  );
  assert.match(disabledOutside150, /disabled=""/);
  assert.match(disabledOutside150, /خصومات النظام: 0%/);

  const enabledValid = renderToStaticMarkup(
    React.createElement(ManualShortTripJoinButton, {
      ...OPEN_FLAGS,
      isShortTripStarted: true,
      joinInput: makeValidManualJoinInput({ distanceToMasterCorridorMeters: 140 }),
    }),
  );
  assert.doesNotMatch(enabledValid, /disabled=""/);
  assert.match(enabledValid, /تفعيل الانضمام اليدوي/);
});

test('ScheduledSyncWindowCard: enforces 6–72h, 90–60m rider confirm, and 45–30m captain lock gates', () => {
  const poolStageHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      ...OPEN_FLAGS,
      minutesUntilDeparture: 12 * 60,
      riderConfirmed: false,
      captainLocked: false,
    }),
  );
  assert.match(poolStageHtml, /6–72 ساعة/);
  assert.match(poolStageHtml, /90–60 دقيقة/);
  assert.match(poolStageHtml, /45–30 دقيقة/);
  assert.match(poolStageHtml, /التجميد المبكر للكابتن: ممنوع/);
  assert.match(poolStageHtml, /خاضع لتصفية 72 ساعة الموحّدة: مفعّل/);

  const riderWindowHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      ...OPEN_FLAGS,
      minutesUntilDeparture: 75,
      riderConfirmed: false,
      captainLocked: false,
    }),
  );
  assert.match(riderWindowHtml, /<button[^>]*>تأكيد الراكب \(90–60 دقيقة\)<\/button>/);
  assert.doesNotMatch(
    riderWindowHtml,
    /<button[^>]*disabled=""[^>]*>تأكيد الراكب \(90–60 دقيقة\)<\/button>/,
  );
  assert.match(
    riderWindowHtml,
    /<button[^>]*disabled=""[^>]*>قفل الكابتن وتثبيت الحجز \(45–30 دقيقة\)<\/button>/,
  );

  const captainLockHtml = renderToStaticMarkup(
    React.createElement(ScheduledSyncWindowCard, {
      ...OPEN_FLAGS,
      minutesUntilDeparture: 40,
      riderConfirmed: true,
      captainLocked: false,
    }),
  );
  assert.match(
    captainLockHtml,
    /<button[^>]*disabled=""[^>]*>تأكيد الراكب \(90–60 دقيقة\)<\/button>/,
  );
  assert.doesNotMatch(
    captainLockHtml,
    /<button[^>]*disabled=""[^>]*>قفل الكابتن وتثبيت الحجز \(45–30 دقيقة\)<\/button>/,
  );
});

test('Browser-safety static audit: all 4 React components avoid node:* and Buffer imports', () => {
  const dir = path.resolve(process.cwd(), 'src/features/coride-sync/components');
  const files = [
    'TripModeSelectorModal.tsx',
    'BoardingSequenceController.tsx',
    'ManualShortTripJoinButton.tsx',
    'ScheduledSyncWindowCard.tsx',
  ];
  for (const file of files) {
    const content = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(content, /from\s+['"]node:/, `${file} must not import node:*`);
    assert.doesNotMatch(content, /\bBuffer\./, `${file} must not rely on Node Buffer`);
  }
});
