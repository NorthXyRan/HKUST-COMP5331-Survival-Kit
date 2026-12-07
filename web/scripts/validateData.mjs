import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webRoot, '..');
const dataPath = path.join(webRoot, 'src', 'data', 'courseData.json');

const db = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

const chapterIds = new Set(db.chapters.map((c) => c.id));
const topicIds = new Set(db.topics.map((t) => t.id));
const deckById = new Map(db.decks.map((d) => [d.id, d]));
const setIds = new Set(db.sets.map((s) => s.id));

let errors = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error('VALIDATION ERROR:', msg);
    errors += 1;
  }
}

for (const d of db.decks) {
  assert(fs.existsSync(path.join(repoRoot, d.pdfPath)), `Missing deck PDF: ${d.pdfPath}`);
  assert(fs.existsSync(path.join(repoRoot, d.sourcePath)), `Missing deck PPT: ${d.sourcePath}`);
  if (d.stepsPdfPath) {
    assert(
      fs.existsSync(path.join(webRoot, 'public', d.stepsPdfPath)),
      `Missing animation steps PDF: ${d.stepsPdfPath}`
    );
  }
}

for (const t of db.topics) {
  assert(chapterIds.has(t.chapterId), `Topic ${t.id} references unknown chapter ${t.chapterId}`);
  for (const sr of t.slideRanges) {
    const deck = deckById.get(sr.deckId);
    assert(Boolean(deck), `Topic ${t.id} references unknown deck ${sr.deckId}`);
    if (deck) {
      assert(
        sr.startPage >= 1 && sr.startPage <= sr.endPage && sr.endPage <= deck.pageCount,
        `Topic ${t.id} slideRange out of bounds: ${JSON.stringify(sr)}`
      );
    }
  }
}

for (const e of db.edges) {
  assert(topicIds.has(e.source) && topicIds.has(e.target), `Invalid edge ${e.source} -> ${e.target}`);
}

for (const q of db.questions) {
  assert(setIds.has(q.setId), `Question ${q.id} unknown setId ${q.setId}`);
  assert(fs.existsSync(path.join(repoRoot, q.questionPdf)), `Missing question PDF: ${q.questionPdf}`);
  if (q.solutionPdf) {
    assert(fs.existsSync(path.join(repoRoot, q.solutionPdf)), `Missing solution PDF: ${q.solutionPdf}`);
  }
  assert(q.topicIds.length > 0 && q.topicIds.every((id) => topicIds.has(id)), `Invalid topicIds on ${q.id}`);
  assert(q.topicIds.includes(q.primaryTopicId), `primaryTopicId missing from topicIds on ${q.id}`);
}

if (errors > 0) {
  process.exit(1);
}

console.log(
  `Validated courseData.json: ${db.chapters.length} chapters, ${db.topics.length} topics, ${db.decks.length} decks, ${db.sets.length} sets, ${db.questions.length} questions.`
);
