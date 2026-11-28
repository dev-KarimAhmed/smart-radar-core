import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  assertNoForbiddenFinancialTerms,
  readTsFilesRecursive,
} from './whatsapp-groups-test-helpers';

const FORBIDDEN_IMPORT_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /supabase/i, reason: 'Direct Supabase import is forbidden in presentational UI' },
  { pattern: /admin-api-client/i, reason: 'Direct admin-api-client import is forbidden in presentational UI' },
  { pattern: /whatsapp-groups-admin-api/i, reason: 'Direct admin API wrapper import is forbidden in presentational UI' },
  { pattern: /^axios($|\/)/i, reason: 'Direct axios import is forbidden in presentational UI' },
  { pattern: /(?:^|\/)services\//i, reason: 'Direct service import is forbidden in presentational UI (use a hook)' },
  { pattern: /(?:^|\/)api\//i, reason: 'Direct API route import is forbidden in presentational UI' },
];

const FORBIDDEN_CALL_NAMES = new Set([
  'fetch',
  'adminFetch',
  'axios',
  'formatOperationalDuration',
  'buildWhatsAppGroupShareUrl',
  'isValidWhatsAppGroupCodeFormat',
  'normalizeWhatsAppGroupCode',
  'computeNonOverlappingSeconds',
  'evaluateAndRecordQualifiedTrip',
  'useEffect',
  'useState',
]);

const FORBIDDEN_MEMBER_CALLS = new Set([
  'rpc',
  'from',
  'writeText',
  'getItem',
  'setItem',
  'removeItem',
]);

function collectWhatsAppPresentationComponents(): string[] {
  const wgComponents = readTsFilesRecursive(path.resolve('src/features/whatsapp-groups/components')).filter(
    (f) => f.endsWith('.tsx'),
  );
  const adminPanelsDir = path.resolve('src/features/admin/components/admin/panels');
  const adminWgComponents = fs
    .readdirSync(adminPanelsDir)
    .filter((name) => /^whatsapp-group.*\.tsx$/.test(name))
    .map((name) => path.join(adminPanelsDir, name))
    .sort();
  return [...wgComponents, ...adminWgComponents];
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    return (
      clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((el) => el.isTypeOnly)
    );
  }
  return false;
}

function auditPresentationalComponent(filePath: string): string[] {
  const rel = path.relative(process.cwd(), filePath).replaceAll('\\', '/');
  const src = fs.readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: string[] = [];

  const pushAt = (node: ts.Node, message: string) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    violations.push(`${rel}:${line} ${message}`);
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      for (const rule of FORBIDDEN_IMPORT_PATTERNS) {
        if (rule.pattern.test(spec)) {
          pushAt(node, `${rule.reason} ("${spec}")`);
        }
      }
      const isContractOrConstants =
        spec.endsWith('/whatsapp-groups/contract') ||
        spec === '../constants' ||
        spec.endsWith('/whatsapp-groups/constants');
      if (isContractOrConstants && !isTypeOnlyImport(node)) {
        pushAt(
          node,
          `Runtime value import from "${spec}" is forbidden in presentational UI (type-only import allowed)`,
        );
      }
    }

    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr) && FORBIDDEN_CALL_NAMES.has(expr.text)) {
        pushAt(node, `Forbidden call "${expr.text}()" inside presentational UI`);
      } else if (ts.isPropertyAccessExpression(expr)) {
        const propName = expr.name.text;
        const objText = expr.expression.getText(sf);
        if (
          objText === 'supabase' ||
          objText === 'localStorage' ||
          objText === 'sessionStorage' ||
          objText === 'window.localStorage' ||
          objText === 'navigator.clipboard'
        ) {
          pushAt(node, `Forbidden direct client/storage call "${objText}.${propName}()" in presentational UI`);
        } else if (FORBIDDEN_MEMBER_CALLS.has(propName)) {
          pushAt(node, `Forbidden member call ".${propName}()" in presentational UI`);
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (!/const styles = \{[\s\S]*\} as const;/.test(src)) {
    violations.push(`${rel}:1 Missing "const styles = { ... } as const;" block`);
  }
  if (/className="[^"]+"/.test(src)) {
    violations.push(`${rel}:1 Inline className string is forbidden in presentational UI`);
  }
  if (/catch\s*\([^)]*:\s*any\b/.test(src)) {
    violations.push(`${rel}:1 Untyped catch(err: any) is forbidden`);
  }

  return violations;
}

// -----------------------------------------------------------------------------
// Gate 1: Enforce Dumb / Presentational Discipline on ALL Special Link UI Files
// -----------------------------------------------------------------------------
const uiComponents = collectWhatsAppPresentationComponents();
assert.equal(uiComponents.length, 8, `Expected 8 Special Link UI components, found ${uiComponents.length}`);

const allViolations: string[] = [];
for (const filePath of uiComponents) {
  const rel = path.relative(process.cwd(), filePath).replaceAll('\\', '/');
  const src = fs.readFileSync(filePath, 'utf8');
  assert.ok(src.split('\n').length <= 250, `UI component "${rel}" exceeds 250-line ceiling`);
  assertNoForbiddenFinancialTerms(src, rel);
  allViolations.push(...auditPresentationalComponent(filePath));
}
assert.deepEqual(allViolations, [], `Dumb UI violations detected:\n${allViolations.join('\n')}`);

// -----------------------------------------------------------------------------
// Gate 2: Verify ALL Special Link Hooks (Protocol 16, Type Safety, Unmount & Ref Guards)
// -----------------------------------------------------------------------------
const specialLinkHooks = [
  path.resolve('src/features/whatsapp-groups/hooks/use-whatsapp-group-listener.ts'),
  path.resolve('src/features/whatsapp-groups/hooks/use-whatsapp-group-leader-minutes.ts'),
  path.resolve('src/features/whatsapp-groups/hooks/use-whatsapp-group-registration-field.ts'),
  path.resolve('src/features/admin/hooks/use-admin-whatsapp-groups.ts'),
  path.resolve('src/features/admin/hooks/use-admin-whatsapp-group-create.ts'),
];
for (const hookPath of specialLinkHooks) {
  const rel = path.relative(process.cwd(), hookPath).replaceAll('\\', '/');
  const src = fs.readFileSync(hookPath, 'utf8');
  assert.ok(src.split('\n').length <= 250, `Hook "${rel}" exceeds 250-line ceiling`);
  assertNoForbiddenFinancialTerms(src, rel);
  assert.equal(/catch\s*\([^)]*:\s*any\b/.test(src), false, `Hook "${rel}" must use catch(err: unknown)`);
}

// Verify inFlightCodeRef resets in finally blocks of useWhatsAppGroupListener
const listenerSrc = fs.readFileSync(specialLinkHooks[0], 'utf8');
const finallyInFlightResets = listenerSrc.match(/finally\s*\{[\s\S]*?inFlightCodeRef\.current\s*=\s*null;/g) || [];
assert.ok(
  finallyInFlightResets.length >= 2,
  'useWhatsAppGroupListener must reset inFlightCodeRef.current = null inside finally of both join & switch flows',
);
assert.match(listenerSrc, /if\s*\(!isMountedRef\.current\)\s*return;/);
assert.match(listenerSrc, /isConfirmingRef\.current\s*=\s*true;/);
assert.match(listenerSrc, /finally\s*\{[\s\S]*?isConfirmingRef\.current\s*=\s*false;/);

// Verify post-await cancelled guards in useWhatsAppGroupLeaderMinutes
const leaderMinutesSrc = fs.readFileSync(specialLinkHooks[1], 'utf8');
const postAwaitCancelled = leaderMinutesSrc.match(/await\s+[^\n]+\n\s*if\s*\(cancelled\)\s*return;/g) || [];
assert.ok(
  postAwaitCancelled.length >= 2,
  'useWhatsAppGroupLeaderMinutes must check if (cancelled) immediately after each await before setState',
);

// Verify RC-03 (loadRequestIdRef + togglingRef) & RC-04 (submittingRef) in admin hooks
const adminGroupsHookSrc = fs.readFileSync(specialLinkHooks[3], 'utf8');
assert.match(adminGroupsHookSrc, /const reqId = \+\+loadRequestIdRef\.current;/);
assert.match(adminGroupsHookSrc, /reqId !== loadRequestIdRef\.current/);
assert.match(adminGroupsHookSrc, /if\s*\(togglingRef\.current\)\s*return;/);
assert.match(adminGroupsHookSrc, /finally\s*\{[\s\S]*?togglingRef\.current\s*=\s*false;/);

const adminCreateHookSrc = fs.readFileSync(specialLinkHooks[4], 'utf8');
assert.match(adminCreateHookSrc, /if\s*\(submittingRef\.current\)\s*return;/);
assert.match(adminCreateHookSrc, /finally\s*\{[\s\S]*?submittingRef\.current\s*=\s*false;/);

// Verify OFF-02 online recovery listeners with cleanup
assert.match(listenerSrc, /window\.addEventListener\('online',\s*handleOnline\)/);
assert.match(listenerSrc, /window\.removeEventListener\('online',\s*handleOnline\)/);
assert.match(leaderMinutesSrc, /window\.addEventListener\('online',\s*handleOnline\)/);
assert.match(leaderMinutesSrc, /window\.removeEventListener\('online',\s*handleOnline\)/);

// Verify EB-01 & EB-02 isolated WhatsAppGroupErrorBoundary wrapping
for (const file of [
  'src/features/whatsapp-groups/components/whatsapp-group-coordinator.tsx',
  'src/features/whatsapp-groups/components/history-group-minutes-row.tsx',
  'src/features/whatsapp-groups/components/whatsapp-group-registration-field.tsx',
]) {
  assert.match(fs.readFileSync(path.resolve(file), 'utf8'), /<WhatsAppGroupErrorBoundary\s+scope="/);
}

console.log(
  `CMD-DUMB-UI-WG guard passed: ${uiComponents.length} presentational components & ${specialLinkHooks.length} hooks verified (0 violations)`,
);
