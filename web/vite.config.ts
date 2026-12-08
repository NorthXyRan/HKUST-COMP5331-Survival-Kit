import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const repoRoot = path.resolve(__dirname, '..');
const mountedFolders = ['Slides', 'Exams', 'Hw', 'Inclass'];

function getAllowedRepoAssets(): Set<string> {
  const allowed = new Set<string>();
  try {
    const tracked = execSync(
      'git ls-files --cached --others --exclude-standard',
      { cwd: repoRoot, encoding: 'utf8' }
    )
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const rel of tracked) {
      if (mountedFolders.some((dir) => rel.startsWith(`${dir}/`))) {
        allowed.add(rel);
      }
    }
  } catch {
    // Fallback if git is unavailable
  }
  // Always include exported Slides/*.pdf and Slides/*.ppt(x)
  const slidesDir = path.join(repoRoot, 'Slides');
  if (fs.existsSync(slidesDir)) {
    for (const name of fs.readdirSync(slidesDir)) {
      if (/\.(pdf|ppt|pptx)$/i.test(name) && !name.startsWith('~$')) {
        allowed.add(`Slides/${name}`);
      }
    }
  }
  return allowed;
}

function repoMaterialsPlugin(): Plugin {
  const allowed = getAllowedRepoAssets();

  return {
    name: 'comp5331-repo-materials',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next();
        const cleanUrl = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
        if (!mountedFolders.some((dir) => cleanUrl.startsWith(`${dir}/`))) {
          return next();
        }
        const fullPath = path.resolve(repoRoot, cleanUrl);
        if (!fullPath.startsWith(repoRoot) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          return next();
        }
        const ext = path.extname(fullPath).toLowerCase();
        const mime =
          ext === '.pdf'
            ? 'application/pdf'
            : ext === '.ppt'
              ? 'application/vnd.ms-powerpoint'
              : ext === '.pptx'
                ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
                : 'application/octet-stream';
        const stat = fs.statSync(fullPath);
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Accept-Ranges', 'bytes');
        fs.createReadStream(fullPath).pipe(res);
      });
    },
    closeBundle() {
      const outDir = path.resolve(__dirname, 'dist');
      for (const rel of allowed) {
        const src = path.join(repoRoot, rel);
        if (!fs.existsSync(src)) continue;
        const dest = path.join(outDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
    },
  };
}

// Fields that live in courseData.json for authoring/validation but no view reads.
// Dropping them from the browser bundle cuts the course-data chunk by ~25%.
const RUNTIME_OMITTED_QUESTION_FIELDS = ['subparts'];

function slimCourseDataPlugin(): Plugin {
  return {
    name: 'comp5331-slim-course-data',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('src/data/courseData.json')) return null;
      const data = JSON.parse(code);
      for (const q of data.questions ?? []) {
        for (const field of RUNTIME_OMITTED_QUESTION_FIELDS) delete q[field];
      }
      return { code: JSON.stringify(data), map: null };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [slimCourseDataPlugin(), repoMaterialsPlugin()],
  // Emit JSON as JSON.parse('...'), which browsers parse faster than an object literal.
  json: {
    stringify: true,
  },
  server: {
    port: 5173,
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/pdfjs-dist')) return 'vendor-pdfjs';
          if (id.includes('node_modules/d3')) return 'vendor-d3';
          if (id.includes('src/data/courseData.json')) return 'course-data';
        },
      },
    },
  },
});
