import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { RpcLikeClient } from './whatsapp-group-membership';

export const FORBIDDEN_FINANCIAL_TERMS: ReadonlyArray<RegExp> = [
  /\bbalance\b/i,
  /\bcommission\b/i,
  /\bwallet\b/i,
  /\bpayout\b/i,
  /\bsettlement\b/i,
  /\bhourly_rate\b/i,
  /\bprice_per_minute\b/i,
  /\bcurrency\b/i,
  /\bamount\b/i,
  /\bmoney\b/i,
  /\bcash\b/i,
  /رصيد/,
  /عمولة/,
  /محفظة/,
  /مبلغ/,
  /تسوية/,
  /أرباح/,
  /مستحقات/,
];

export function assertNoForbiddenFinancialTerms(source: string, label: string): void {
  for (const pattern of FORBIDDEN_FINANCIAL_TERMS) {
    assert.equal(
      pattern.test(source),
      false,
      `${label} must not contain forbidden financial term: ${pattern}`,
    );
  }
}

export function readTsFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...readTsFilesRecursive(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) result.push(full);
  }
  return result;
}

export interface MockGroupState {
  id: string;
  code: string;
  name: string;
  active: boolean;
  leaderCaptainId: string;
  seconds: number;
}

export interface MockMemberState {
  groupId: string;
  role: 'CAPTAIN' | 'RIDER';
  joinedAt: string;
}

export interface MockMembershipEnv {
  groups: Map<string, MockGroupState>;
  memberships: Map<string, MockMemberState>;
  userProfiles: Map<string, { role: 'CAPTAIN' | 'RIDER'; rank: string }>;
  makeClientFor: (userId: string) => RpcLikeClient;
}

export function createMockMembershipEnv(): MockMembershipEnv {
  const groups = new Map<string, MockGroupState>([
    ['grp-a', { id: 'grp-a', code: 'WA_AMMAN_01', name: 'Amman North', active: true, leaderCaptainId: 'cap-leader-1', seconds: 900 }],
    ['grp-b', { id: 'grp-b', code: 'WA_ZARQA_02', name: 'Zarqa Center', active: true, leaderCaptainId: 'cap-leader-2', seconds: 120 }],
    ['grp-off', { id: 'grp-off', code: 'WA_PAUSED_03', name: 'Paused Group', active: false, leaderCaptainId: 'cap-leader-3', seconds: 0 }],
  ]);
  const memberships = new Map<string, MockMemberState>();
  const userProfiles = new Map<string, { role: 'CAPTAIN' | 'RIDER'; rank: string }>([
    ['rider-1', { role: 'RIDER', rank: 'BRONZE' }],
    ['captain-1', { role: 'CAPTAIN', rank: 'DIAMOND' }],
  ]);

  const makeClientFor = (userId: string): RpcLikeClient => ({
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      const profile = userProfiles.get(userId);
      if (!profile) {
        return { data: { success: false, status: 'AUTHENTICATION_REQUIRED' }, error: null };
      }
      if (fn === 'join_whatsapp_group_by_code') {
        const cleanCode = String(args.p_group_code ?? '').trim().toLowerCase();
        if (!cleanCode) return { data: { success: false, status: 'MISSING_GROUP_CODE' }, error: null };
        const target = Array.from(groups.values()).find((g) => g.code.toLowerCase() === cleanCode && g.active);
        if (!target) return { data: { success: false, status: 'GROUP_NOT_FOUND' }, error: null };
        const existing = memberships.get(userId);
        if (!existing) {
          memberships.set(userId, { groupId: target.id, role: profile.role, joinedAt: '2026-11-24T12:00:00Z' });
          return { data: { success: true, status: 'JOINED', group_id: target.id, group_code: target.code, group_name: target.name, user_role: profile.role }, error: null };
        }
        if (existing.groupId === target.id) {
          return { data: { success: true, status: 'ALREADY_MEMBER', group_id: target.id, group_code: target.code, group_name: target.name, user_role: profile.role }, error: null };
        }
        const current = groups.get(existing.groupId)!;
        return {
          data: {
            success: false, status: 'SWITCH_CONFIRMATION_REQUIRED',
            current_group_id: current.id, current_group_code: current.code, current_group_name: current.name,
            target_group_id: target.id, target_group_code: target.code, target_group_name: target.name,
          },
          error: null,
        };
      }
      if (fn === 'confirm_whatsapp_group_switch') {
        if (args.p_confirm !== true) return { data: { success: true, status: 'KEPT_CURRENT_GROUP' }, error: null };
        const cleanCode = String(args.p_target_group_code ?? '').trim().toLowerCase();
        const target = Array.from(groups.values()).find((g) => g.code.toLowerCase() === cleanCode && g.active);
        if (!target) return { data: { success: false, status: 'GROUP_NOT_FOUND' }, error: null };
        const prev = memberships.get(userId)?.groupId ?? null;
        memberships.set(userId, { groupId: target.id, role: profile.role, joinedAt: '2026-11-24T13:00:00Z' });
        return { data: { success: true, status: 'SWITCHED_GROUP', previous_group_id: prev, group_id: target.id, group_code: target.code, group_name: target.name, user_role: profile.role }, error: null };
      }
      return { data: null, error: { message: `Unknown RPC: ${fn}` } };
    },
  });

  return { groups, memberships, userProfiles, makeClientFor };
}
