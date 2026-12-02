import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();

import path from 'path';
import { seedQuickFaqItems } from '../src/features/quick-faq/services/quick-faq-store.server';
import type { CreateQuickFaqInput, QuickFaqRole, QuickFaqScope } from '../src/features/quick-faq/types';
import {
  parseBulletQaFile,
  type ParsedSectionQa,
} from './seed-quick-faq-parsers';

const KNOWLEDGE_ROOT = 'C:\\Users\\Me\\Downloads\\ai-chat-subsystem-v1\\subsystems\\ai-chat\\knowledge';

function pairItems(
  arList: ParsedSectionQa[],
  enList: ParsedSectionQa[],
  role: QuickFaqRole,
  scope: QuickFaqScope,
  startOrder = 1,
): CreateQuickFaqInput[] {
  return arList.map((arItem, idx) => ({
    role,
    scope,
    questionAr: arItem.question,
    answerAr: arItem.answer,
    questionEn: enList[idx]?.question || '',
    answerEn: enList[idx]?.answer || '',
    sortOrder: startOrder + idx,
    isActive: true,
  }));
}

function classifyCaptainGuideSection(sectionTitle: string): QuickFaqScope {
  if (/حادي عشر|Eleventh|Referral/i.test(sectionTitle)) return 'referral';
  if (/رابعاً|خامساً|سادساً|تاسعاً|عاشراً|Fourth|Fifth|Sixth|Ninth|Tenth/i.test(sectionTitle)) {
    return 'advertiser';
  }
  return 'captain_user';
}

function buildCaptainItems(): CreateQuickFaqInput[] {
  const genAr = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'general-faq.md'));
  const genEn = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'general-faq.en.md'));
  const generalItems = pairItems(genAr, genEn, 'captain', 'general', 1);

  const capAr = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'roles', 'captain-guide.md'));
  const capEn = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'roles', 'captain-guide.en.md'));
  const mktAr = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'roles', 'captain-marketer-guide.md'));
  const mktEn = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'roles', 'captain-marketer-guide.en.md'));

  const referralItems: CreateQuickFaqInput[] = [];
  const advertiserItems: CreateQuickFaqInput[] = [];
  const userItems: CreateQuickFaqInput[] = [];

  capAr.forEach((arItem, idx) => {
    const scope = classifyCaptainGuideSection(arItem.sectionTitle);
    const target =
      scope === 'referral' ? referralItems : scope === 'advertiser' ? advertiserItems : userItems;
    target.push({
      role: 'captain',
      scope,
      questionAr: arItem.question,
      answerAr: arItem.answer,
      questionEn: capEn[idx]?.question || '',
      answerEn: capEn[idx]?.answer || '',
      sortOrder: target.length + 1,
      isActive: true,
    });
  });

  mktAr.forEach((arItem, idx) => {
    const isReferral = /سادساً|Sixth|Referral/i.test(arItem.sectionTitle);
    const target = isReferral ? referralItems : advertiserItems;
    target.push({
      role: 'captain',
      scope: isReferral ? 'referral' : 'advertiser',
      questionAr: arItem.question,
      answerAr: arItem.answer,
      questionEn: mktEn[idx]?.question || '',
      answerEn: mktEn[idx]?.answer || '',
      sortOrder: target.length + 1,
      isActive: true,
    });
  });

  return [...generalItems, ...referralItems, ...advertiserItems, ...userItems];
}

async function main() {
  const genAr = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'general-faq.md'));
  const genEn = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'general-faq.en.md'));
  const riderAr = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'roles', 'rider-guide.md'));
  const riderEn = parseBulletQaFile(path.join(KNOWLEDGE_ROOT, 'roles', 'rider-guide.en.md'));

  const riderItems = [
    ...pairItems(genAr, genEn, 'rider', 'general', 1),
    ...pairItems(riderAr, riderEn, 'rider', 'role_specific', 1),
  ];
  const captainItems = buildCaptainItems();

  const riderRes = await seedQuickFaqItems(riderItems, 'rider');
  console.log(`Seeded ${riderRes.count} Rider items -> ${riderRes.target}`);

  const captainRes = await seedQuickFaqItems(captainItems, 'captain');
  console.log(`Seeded ${captainRes.count} Captain items -> ${captainRes.target}`);
  console.log('- Captain General (العام):', captainItems.filter((i) => i.scope === 'general').length);
  console.log('- Captain Referral (الرابط):', captainItems.filter((i) => i.scope === 'referral').length);
  console.log('- Captain Advertiser (المعلن):', captainItems.filter((i) => i.scope === 'advertiser').length);
  console.log('- Captain User (المستخدم):', captainItems.filter((i) => i.scope === 'captain_user').length);
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
