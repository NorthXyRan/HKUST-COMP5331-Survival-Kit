import type { PDFDocumentProxy } from 'pdfjs-dist';

type PdfJs = typeof import('pdfjs-dist');

// PDF.js (~110 KB gzip) is loaded on first PDF use instead of on page load,
// so the Explorer graph paints without waiting for it.
let pdfjsPromise: Promise<PdfJs> | null = null;

function getPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    });
    pdfjsPromise.catch(() => {
      pdfjsPromise = null;
    });
  }
  return pdfjsPromise;
}

/** Warm the PDF engine in the background once the first screen is idle. */
export function preloadPdfEngine(): void {
  getPdfJs().catch(() => {});
}

export interface PdfPageSize {
  width: number;
  height: number;
}

export interface PdfDocGeometry {
  pageCount: number;
  pages: PdfPageSize[];
}

const docCache = new Map<string, Promise<PDFDocumentProxy>>();
const geomCache = new Map<string, Promise<PdfDocGeometry>>();
const bitmapCache = new Map<string, string>();
// Bounded so long reading sessions at high zoom don't exhaust image/GPU memory
// (Chrome then stops painting parts of the window until a reload).
const MAX_BITMAP_CACHE = 24;
const MAX_CANVAS_WIDTH = 3840;
const MAX_CANVAS_AREA = 9_000_000;

export function resolveAssetUrl(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '');
  return `./${clean.split('/').map(encodeURIComponent).join('/')}`;
}

export function loadPdfDocument(relPath: string): Promise<PDFDocumentProxy> {
  const url = resolveAssetUrl(relPath);
  const existing = docCache.get(url);
  if (existing) return existing;

  const promise = getPdfJs().then(
    (pdfjsLib) =>
      pdfjsLib.getDocument({
        url,
        cMapPacked: true,
      }).promise
  );

  promise.catch(() => {
    docCache.delete(url);
  });

  docCache.set(url, promise);
  return promise;
}

export function getPdfDocumentGeometry(relPath: string): Promise<PdfDocGeometry> {
  const existing = geomCache.get(relPath);
  if (existing) return existing;

  const promise = loadPdfDocument(relPath).then(async (doc) => {
    const pageNums = Array.from({ length: doc.numPages }, (_, idx) => idx + 1);
    const pages = await Promise.all(
      pageNums.map(async (num) => {
        const p = await doc.getPage(num);
        const vp = p.getViewport({ scale: 1 });
        return { width: vp.width, height: vp.height };
      })
    );
    return { pageCount: doc.numPages, pages };
  });

  promise.catch(() => {
    geomCache.delete(relPath);
  });

  geomCache.set(relPath, promise);
  return promise;
}

export async function mountPdfPageTextLayer(
  relPath: string,
  pageNumber: number,
  containerEl: HTMLElement,
  scale: number
): Promise<{
  updateScale: (nextScale: number) => void;
  cancel: () => void;
}> {
  const [pdfjsLib, doc] = await Promise.all([getPdfJs(), loadPdfDocument(relPath)]);
  const clampedPage = Math.max(1, Math.min(doc.numPages, pageNumber));
  const page = await doc.getPage(clampedPage);

  containerEl.innerHTML = '';
  const viewport = page.getViewport({ scale });
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container: containerEl,
    viewport,
  });

  await textLayer.render();

  const endOfContent = document.createElement('div');
  endOfContent.className = 'endOfContent';
  containerEl.appendChild(endOfContent);

  return {
    updateScale: (nextScale: number) => {
      textLayer.update({
        viewport: page.getViewport({ scale: nextScale }),
      });
    },
    cancel: () => {
      textLayer.cancel();
    },
  };
}

function setCachedBitmap(key: string, dataUrl: string): void {
  if (bitmapCache.has(key)) {
    bitmapCache.delete(key);
  } else if (bitmapCache.size >= MAX_BITMAP_CACHE) {
    const oldest = bitmapCache.keys().next().value;
    if (oldest) bitmapCache.delete(oldest);
  }
  bitmapCache.set(key, dataUrl);
}

export async function renderPdfPageToDataUrl(
  relPath: string,
  pageNumber: number,
  targetPixelWidth: number
): Promise<{ dataUrl: string; pageCount: number; width: number; height: number }> {
  const doc = await loadPdfDocument(relPath);
  const clampedPage = Math.max(1, Math.min(doc.numPages, pageNumber));
  const page = await doc.getPage(clampedPage);
  const baseViewport = page.getViewport({ scale: 1 });

  const maxAreaWidth = Math.floor(
    Math.sqrt((MAX_CANVAS_AREA * baseViewport.width) / Math.max(1, baseViewport.height))
  );
  const safeMaxWidth = Math.min(MAX_CANVAS_WIDTH, maxAreaWidth);
  const quantizedWidth = Math.max(
    640,
    Math.min(safeMaxWidth, Math.round(targetPixelWidth / 160) * 160)
  );
  const cacheKey = `${relPath}::${clampedPage}::${quantizedWidth}`;
  const scale = quantizedWidth / baseViewport.width;
  const viewport = page.getViewport({ scale });

  const cached = bitmapCache.get(cacheKey);
  if (cached) {
    return {
      dataUrl: cached,
      pageCount: doc.numPages,
      width: baseViewport.width,
      height: baseViewport.height,
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
  }).promise;

  const dataUrl = canvas.toDataURL('image/webp', 0.9);
  // Free the canvas backing store now instead of whenever GC gets to it.
  canvas.width = 0;
  canvas.height = 0;
  setCachedBitmap(cacheKey, dataUrl);

  return {
    dataUrl,
    pageCount: doc.numPages,
    width: baseViewport.width,
    height: baseViewport.height,
  };
}

export function warmAdjacentPages(relPath: string, centerPage: number, targetPixelWidth: number): void {
  loadPdfDocument(relPath)
    .then((doc) => {
      const neighbors = [centerPage + 1, centerPage - 1, centerPage + 2];
      for (const p of neighbors) {
        if (p >= 1 && p <= doc.numPages) {
          renderPdfPageToDataUrl(relPath, p, targetPixelWidth).catch(() => {});
        }
      }
    })
    .catch(() => {});
}
