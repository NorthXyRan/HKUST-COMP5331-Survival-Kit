import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webRoot, '..');
const dataPath = path.join(webRoot, 'src', 'data', 'courseData.json');
const standardFontDir = path.join(
  webRoot,
  'node_modules',
  'pdfjs-dist',
  'standard_fonts'
);

const SOLUTION_MARKER_RE =
  /(?:^|[-_ .0-9])(sol|sols|solution|solutions|ans|answer|answers|key)(?:$|[-_ .0-9])/i;

const ROLE_STOPWORDS = new Set([
  'sol',
  'sols',
  'solution',
  'solutions',
  'ans',
  'answer',
  'answers',
  'key',
  'exam',
  'paper',
  'question',
  'questions',
  'reconstructed',
  'clean',
  'typeset',
  'official',
]);

function getWhitelistedRepoPdfs() {
  try {
    return execSync(
      'git ls-files --cached --others --exclude-standard -- Hw Exams Inclass',
      { cwd: repoRoot, encoding: 'utf8' }
    )
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s.toLowerCase().endsWith('.pdf') && fs.existsSync(path.join(repoRoot, s)));
  } catch {
    return [];
  }
}

function extractIdentityTokens(relPath) {
  const stem = path
    .basename(relPath, path.extname(relPath))
    .toLowerCase()
    .replace(/(hw\d+|ex\d+|exercise\d+)(sol|solution|ans|answer)\b/g, '$1_$2');
  return stem
    .split(/[-_ .]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !ROLE_STOPWORDS.has(t));
}

function isCandidateSolutionFile(relPath) {
  const stem = path.basename(relPath, path.extname(relPath));
  return SOLUTION_MARKER_RE.test(stem);
}

function findMatchingSolutionPdf(set, allPdfs, alreadyAssigned) {
  const qRel = set.questionPdf;
  const qDir = path.posix.dirname(qRel);
  const allowedDirs = new Set([
    qDir,
    `${qDir}/Answers`,
    `${qDir}/Solutions`,
    `${qDir}/answers`,
    `${qDir}/solutions`,
  ]);

  const qTokens = extractIdentityTokens(qRel);
  if (qTokens.length === 0) return null;

  const primaryToken =
    qTokens.find((t) => /^(hw\d+|ex\d+|exercise\d+)$/.test(t)) || qTokens[0];
  const dirLower = qDir.toLowerCase();

  let bestPath = null;
  let bestScore = 0;

  for (const cand of allPdfs) {
    if (cand === qRel || cand === set.originalQuestionPdf) continue;
    if (alreadyAssigned.has(cand)) continue;
    const candDir = path.posix.dirname(cand);
    if (!allowedDirs.has(candDir)) continue;
    if (!isCandidateSolutionFile(cand)) continue;

    const cTokens = extractIdentityTokens(cand);
    if (cTokens.length === 0) continue;

    // Exact identity token set match (e.g., hw2.pdf <-> hw2-sol.pdf, 2026Fall_Exam.pdf <-> 2026Fall_Solution.pdf)
    const exactMatch =
      cTokens.length === qTokens.length &&
      qTokens.every((t) => cTokens.includes(t));
    if (exactMatch) {
      const score = 100;
      if (score > bestScore) {
        bestScore = score;
        bestPath = cand;
      }
      continue;
    }

    // Folder-contextual match (e.g., Hw/2018Fall/hw3_2018.pdf <-> Hw/2018Fall/hw3-sol.pdf)
    if (cTokens.includes(primaryToken)) {
      const conflictingHw = cTokens.some(
        (t) => /^(hw\d+|ex\d+|exercise\d+)$/.test(t) && t !== primaryToken
      );
      if (conflictingHw) continue;

      const extraQ = qTokens.filter((t) => !cTokens.includes(t));
      const allExtraExplainedByFolder = extraQ.every((t) => dirLower.includes(t));
      const score = allExtraExplainedByFolder ? 80 : 50;
      if (score > bestScore) {
        bestScore = score;
        bestPath = cand;
      }
    }
  }

  return bestPath;
}

async function detectQuestionStartPages(pdfAbsPath, questions) {
  const sorted = [...questions].sort((a, b) =>
    a.code.localeCompare(b.code, undefined, { numeric: true })
  );
  const fallback = new Map(sorted.map((q) => [q.id, 1]));

  let pdfjs;
  try {
    pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    return fallback;
  }

  try {
    const standardFontDataUrl = fs.existsSync(standardFontDir)
      ? `${pathToFileURL(standardFontDir).href}/`
      : undefined;

    const doc = await pdfjs.getDocument({
      url: pdfAbsPath,
      verbosity: 0,
      standardFontDataUrl,
    }).promise;

    const linesByPage = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rowMap = new Map();
      for (const it of tc.items) {
        if (!('str' in it) || !it.str || !it.str.trim()) continue;
        const y = Math.round(it.transform[5] / 3) * 3;
        if (!rowMap.has(y)) rowMap.set(y, []);
        rowMap.get(y).push({ x: it.transform[4], str: it.str });
      }
      const lines = [...rowMap.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([, arr]) =>
          arr
            .sort((a, b) => a.x - b.x)
            .map((i) => i.str)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
        );
      linesByPage.push({ pageNum: p, lines });
    }

    const result = new Map();
    let minPage = 1;

    for (const q of sorted) {
      const numMatch = q.code.match(/(\d+)/);
      if (!numMatch) {
        result.set(q.id, minPage);
        continue;
      }
      const n = Number(numMatch[1]);
      const qHeaderRe = new RegExp(
        `^(?:Q|Question|Problem|Ex|Exercise)\\s*0?${n}(?:$|\\s*(?:[([.:\\-]|Solution|Answer|[A-Za-z]))`,
        'i'
      );
      const matrixNoiseRe = new RegExp(
        `^Q\\s*0?${n}\\s+(?:\\d+\\.\\d+|0\\s+0\\b)`,
        'i'
      );

      let detectedPage = null;
      for (const { pageNum, lines } of linesByPage) {
        if (pageNum < minPage) continue;
        const hit = lines.some(
          (line) => qHeaderRe.test(line) && !matrixNoiseRe.test(line)
        );
        if (hit) {
          detectedPage = pageNum;
          break;
        }
      }

      if (detectedPage !== null) {
        result.set(q.id, detectedPage);
        minPage = detectedPage;
      } else {
        result.set(q.id, minPage);
      }
    }

    return result;
  } catch {
    return fallback;
  }
}

async function main() {
  const db = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const allPdfs = getWhitelistedRepoPdfs();
  const alreadyAssigned = new Set(
    db.sets.map((s) => s.solutionPdf).filter(Boolean)
  );

  let updatedSets = 0;

  for (const set of db.sets) {
    const hasExistingValidSolution =
      set.solutionPdf && fs.existsSync(path.join(repoRoot, set.solutionPdf));
    if (hasExistingValidSolution) continue;

    const matchedSol = findMatchingSolutionPdf(set, allPdfs, alreadyAssigned);
    if (!matchedSol) continue;

    const setQuestions = db.questions.filter((q) => q.setId === set.id);
    const pageMap = await detectQuestionStartPages(
      path.join(repoRoot, matchedSol),
      setQuestions
    );

    set.solutionPdf = matchedSol;
    alreadyAssigned.add(matchedSol);

    const pageSummary = [];
    for (const q of setQuestions) {
      const startPage = pageMap.get(q.id) ?? 1;
      q.solutionPdf = matchedSol;
      q.solutionStartPage = startPage;
      pageSummary.push(`${q.code}:p.${startPage}`);
    }

    updatedSets += 1;
    console.log(
      `Auto-linked solution PDF for ${set.id} -> ${matchedSol} (${pageSummary.join(', ')})`
    );
  }

  if (updatedSets > 0) {
    fs.writeFileSync(dataPath, `${JSON.stringify(db, null, 2)}\n`, 'utf8');
    console.log(`Updated courseData.json with ${updatedSets} newly discovered solution set(s).`);
  }
}

main().catch((err) => {
  console.error('syncSolutions error:', err);
  process.exit(1);
});
