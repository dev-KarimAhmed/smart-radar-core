import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

async function run() {
  // 1. F-020: Production metadata configures explicit metadataBase (never localhost fallback)
  const layoutSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/layout.tsx'), 'utf8');
  assert.match(layoutSrc, /metadataBase:\s*new URL\(origin\)/);
  assert.match(layoutSrc, /https:\/\/bynkcom\.com/);

  // 2. F-023: RFC 9116 security.txt exists under public/.well-known/security.txt
  const securityTxt = fs.readFileSync(
    path.resolve(process.cwd(), 'public/.well-known/security.txt'),
    'utf8'
  );
  assert.match(securityTxt, /^Contact:/m);
  assert.match(securityTxt, /^Expires:/m);
  assert.match(securityTxt, /^Canonical: https:\/\/bynkcom\.com\/\.well-known\/security\.txt/m);

  // 3. F-006: Permissions manager avoids unsolicited geolocation prompts when state !== granted
  const permSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/permissions/use-permissions-manager.ts'),
    'utf8'
  );
  assert.match(permSrc, /queriedGeoState === 'granted'/);
  assert.match(permSrc, /radar_permissions_dismissed/);

  // 4. F-011: Advertiser ad list prompts for confirmation before deletion
  const advListSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/features/advertiser/components/portal/advertiser-ad-list.tsx'),
    'utf8'
  );
  assert.match(advListSrc, /confirmDeleteId/);

  // 5. F-010 / F-003: Admin login form does not expose hardcoded admin phone in placeholder
  const adminFormSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/features/admin/components/route/admin-login-form.tsx'),
    'utf8'
  );
  assert.equal(adminFormSrc.includes('201551981922'), false);
  assert.match(adminFormSrc, /\+962790000000/);

  // 6. F-014: /driver route alias safely redirects to /captain
  const driverPageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/app/driver/page.tsx'),
    'utf8'
  );
  assert.match(driverPageSrc, /redirect\('\/captain'\)/);

  console.log('security-phase4.test.ts passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
