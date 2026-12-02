import fs from 'fs';

export interface ParsedSectionQa {
  sectionIndex: number;
  sectionTitle: string;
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

export function parseBulletQaFile(filePath: string): ParsedSectionQa[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const items: ParsedSectionQa[] = [];

  let sectionIndex = 0;
  let sectionTitle = '';
  let currentQuestion: string | null = null;
  let answerLines: string[] = [];
  let inAnswer = false;

  const flush = () => {
    if (currentQuestion) {
      const answer = cleanMarkdown(answerLines.join('\n'));
      if (answer) {
        items.push({ sectionIndex, sectionTitle, question: currentQuestion, answer });
      }
    }
    currentQuestion = null;
    answerLines = [];
    inAnswer = false;
  };

  for (const line of lines) {
    if (/^#{2,4}\s+/.test(line)) {
      flush();
      sectionIndex += 1;
      sectionTitle = line.replace(/^#{2,4}\s+/, '').trim();
      continue;
    }

    const qMatch = line.match(
      /^\*\s+\*\*(?:[^*]*(?:سؤال|Inquiry|Question|Position on)[^*]*):\*\*\s*(.+)$/i,
    );
    if (qMatch) {
      flush();
      currentQuestion = qMatch[1].trim();
      continue;
    }

    if (
      currentQuestion &&
      /^\*\s+\*\*(?:[^*]*(?:الرد|الجواب|Response|Answer)[^*]*):\*\*/i.test(line)
    ) {
      inAnswer = true;
      const inline = line.replace(/^\*\s+\*\*[^*]+:\*\*\s*/, '').trim();
      if (inline) answerLines.push(inline);
      continue;
    }

    if (inAnswer) {
      if (/^---\s*$/.test(line)) {
        flush();
        continue;
      }
      answerLines.push(line);
    } else if (currentQuestion && line.trim() && !/^\*\s+\*\*/.test(line)) {
      answerLines.push(line);
    }
  }

  flush();
  return items;
}

export function parseNumberedHeadingQaFile(filePath: string): ParsedSectionQa[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const items: ParsedSectionQa[] = [];

  let sectionIndex = 0;
  let sectionTitle = '';
  let currentQuestion: string | null = null;
  let answerLines: string[] = [];

  const flush = () => {
    if (currentQuestion) {
      const answer = cleanMarkdown(answerLines.join('\n'));
      if (answer) {
        items.push({ sectionIndex, sectionTitle, question: currentQuestion, answer });
      }
    }
    currentQuestion = null;
    answerLines = [];
  };

  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      flush();
      sectionIndex += 1;
      sectionTitle = line.replace(/^##\s+/, '').trim();
      continue;
    }
    const h3 = line.match(/^###\s+(?:\d+\.\s*)?(.+)$/);
    if (h3) {
      flush();
      currentQuestion = h3[1].trim();
      continue;
    }
    if (currentQuestion) {
      if (/^---\s*$/.test(line)) {
        flush();
        continue;
      }
      answerLines.push(line);
    }
  }

  flush();
  return items;
}
