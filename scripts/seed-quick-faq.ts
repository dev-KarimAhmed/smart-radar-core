import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();

import fs from 'fs';
import path from 'path';
import { seedQuickFaqItems } from '../src/features/quick-faq/services/quick-faq-store.server';
import type { CreateQuickFaqInput, QuickFaqScope } from '../src/features/quick-faq/types';

const KNOWLEDGE_ROOT = 'C:\\Users\\Me\\Downloads\\ai-chat-subsystem-v1\\subsystems\\ai-chat\\knowledge';

interface ParsedQa {
  question: string;
  answer: string;
}

function cleanMarkdown(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*>\s?/, '').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseArabicQaFile(filePath: string): ParsedQa[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const items: ParsedQa[] = [];

  let currentQuestion = '';
  let answerLines: string[] = [];
  let inAnswer = false;

  const flush = () => {
    const q = currentQuestion.trim();
    const a = cleanMarkdown(answerLines.join('\n'));
    if (q && a) {
      items.push({ question: q, answer: a });
    }
    currentQuestion = '';
    answerLines = [];
    inAnswer = false;
  };

  for (const line of lines) {
    const qMatch = line.match(/^\*\s*\*\*(?:سؤال استفساري|سؤال المستخدم|السؤال):\*\*\s*(.+)$/);
    if (qMatch) {
      flush();
      currentQuestion = qMatch[1].trim();
      continue;
    }

    if (currentQuestion && /^\*\s*\*\*(?:الرد|المرجع)/.test(line)) {
      inAnswer = true;
      continue;
    }

    if (inAnswer) {
      if (/^---\s*$/.test(line) || /^##\s+/.test(line) || /^###\s+/.test(line)) {
        flush();
        continue;
      }
      answerLines.push(line);
    }
  }

  flush();
  return items;
}

function parseEnglishQaFile(filePath: string): ParsedQa[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const items: ParsedQa[] = [];

  let currentQuestion = '';
  let answerLines: string[] = [];
  let inAnswer = false;

  const flush = () => {
    const q = currentQuestion.trim();
    const a = cleanMarkdown(answerLines.join('\n'));
    if (q && a) items.push({ question: q, answer: a });
    currentQuestion = '';
    answerLines = [];
    inAnswer = false;
  };

  for (const line of lines) {
    const qMatch = line.match(/^\*\s*\*\*(?:Inquiry|Question|User Question):\*\*\s*(.+)$/i);
    if (qMatch) {
      flush();
      currentQuestion = qMatch[1].trim();
      continue;
    }

    if (currentQuestion && /^\*\s*\*\*(?:Guidance|Approved|Official|Reference|AI)/.test(line)) {
      inAnswer = true;
      continue;
    }

    if (inAnswer) {
      if (/^---\s*$/.test(line) || /^##\s+/.test(line) || /^###\s+/.test(line)) {
        flush();
        continue;
      }
      answerLines.push(line);
    }
  }

  flush();
  return items;
}

function buildScopeItems(arFile: string, enFile: string, scope: QuickFaqScope): CreateQuickFaqInput[] {
  const arList = parseArabicQaFile(arFile);
  const enList = parseEnglishQaFile(enFile);

  return arList.map((arItem, idx) => ({
    role: 'rider',
    scope,
    questionAr: arItem.question,
    answerAr: arItem.answer,
    questionEn: enList[idx]?.question || '',
    answerEn: enList[idx]?.answer || '',
    sortOrder: idx + 1,
    isActive: true,
  }));
}

async function main() {
  const generalItems = buildScopeItems(
    path.join(KNOWLEDGE_ROOT, 'general-faq.md'),
    path.join(KNOWLEDGE_ROOT, 'general-faq.en.md'),
    'general',
  );
  const riderItems = buildScopeItems(
    path.join(KNOWLEDGE_ROOT, 'roles', 'rider-guide.md'),
    path.join(KNOWLEDGE_ROOT, 'roles', 'rider-guide.en.md'),
    'role_specific',
  );

  const allItems = [...generalItems, ...riderItems];
  const result = await seedQuickFaqItems(allItems);

  console.log(`Seeded ${result.count} Rider Quick-FAQ items -> target: ${result.target}`);
  console.log(`- General (عام): ${generalItems.length}`);
  console.log(`- Rider Specific (ما يخص المستخدم): ${riderItems.length}`);
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
