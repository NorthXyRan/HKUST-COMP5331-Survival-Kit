"""Losslessly shrink PDFs in place, keeping every page (and so every slide animation step).

What it does: deduplicates byte-identical streams (fonts, repeated content), recompresses
Flate streams at level 9, packs objects into object streams, and linearizes the file.
Nothing is rasterized or downsampled.

Safety: each file is written to a temp file first and only replaces the original when
  1. the decoded content + resources of every page are identical, and
  2. (if pypdfium2 + numpy are installed) every page renders pixel-identical,
and the result is at least MIN_GAIN smaller. Otherwise the original is left untouched.

Usage (from repo root):
  uv venv /tmp/pdfenv && uv pip install --python /tmp/pdfenv/bin/python pikepdf pypdfium2 numpy
  /tmp/pdfenv/bin/python web/scripts/optimize_pdfs.py web/public/slide-steps/*.pdf Slides/*.pdf
"""
import hashlib
import os
import sys
import tempfile

import pikepdf

MIN_GAIN = 0.10
pikepdf.settings.set_flate_compression_level(9)


def _bytes(stream):
    try:
        return stream.read_bytes()
    except pikepdf.PdfError:  # e.g. DCT/JPX images: compare the encoded bytes
        return stream.read_raw_bytes()


def page_fingerprints(pdf):
    out = []
    for page in pdf.pages:
        h = hashlib.sha256()
        contents = page.obj.get('/Contents')
        for c in contents if isinstance(contents, pikepdf.Array) else [contents]:
            if c is not None:
                h.update(_bytes(c))

        def walk(o, depth=0):
            if depth > 6:
                return
            if isinstance(o, pikepdf.Stream):
                h.update(_bytes(o))
                walk(o.stream_dict, depth + 1)
            elif isinstance(o, pikepdf.Dictionary):
                for k in sorted(o.keys()):
                    if k not in ('/Parent', '/Length'):
                        h.update(k.encode())
                        walk(o[k], depth + 1)
            elif isinstance(o, pikepdf.Array):
                for x in o:
                    walk(x, depth + 1)
            else:
                h.update(repr(o).encode())

        walk(page.obj.get('/Resources'))
        out.append(h.hexdigest())
    return out


def pixel_identical(a, b):
    try:
        import numpy as np
        import pypdfium2 as pdfium
    except ImportError:
        return True
    A, B = pdfium.PdfDocument(a), pdfium.PdfDocument(b)
    if len(A) != len(B):
        return False
    for i in range(len(A)):
        x, y = A[i].render(scale=1.0).to_numpy(), B[i].render(scale=1.0).to_numpy()
        if x.shape != y.shape or not np.array_equal(x, y):
            return False
    return True


def stream_key(obj):
    d = sorted((str(k), repr(v)) for k, v in obj.stream_dict.items() if k != '/Length')
    return hashlib.sha256(obj.read_raw_bytes() + repr(d).encode()).hexdigest()


def optimize(src):
    pdf = pikepdf.open(src)
    before = page_fingerprints(pdf)

    canon, remap = {}, {}
    for obj in pdf.objects:
        if isinstance(obj, pikepdf.Stream):
            k = stream_key(obj)
            if k in canon:
                remap[obj.objgen] = canon[k]
            else:
                canon[k] = obj

    def fix(container):
        items = container.items() if isinstance(container, pikepdf.Dictionary) else enumerate(container)
        for k, v in list(items):
            if isinstance(v, (pikepdf.Stream, pikepdf.Dictionary, pikepdf.Array)) and v.is_indirect and v.objgen in remap:
                container[k] = remap[v.objgen]

    for obj in list(pdf.objects):
        if isinstance(obj, pikepdf.Stream):
            fix(obj.stream_dict)
        elif isinstance(obj, (pikepdf.Dictionary, pikepdf.Array)):
            fix(obj)

    fd, tmp = tempfile.mkstemp(suffix='.pdf', dir=os.path.dirname(os.path.abspath(src)))
    os.close(fd)
    try:
        pdf.save(tmp, compress_streams=True, recompress_flate=True,
                 object_stream_mode=pikepdf.ObjectStreamMode.generate, linearize=True)
        pdf.close()
        old, new = os.path.getsize(src), os.path.getsize(tmp)
        if new > old * (1 - MIN_GAIN):
            return f'skip  (only {100 * (1 - new / old):.0f}% smaller)'
        with pikepdf.open(tmp) as out:
            if page_fingerprints(out) != before:
                return 'skip  (page content differs)'
        if not pixel_identical(src, tmp):
            return 'skip  (rendering differs)'
        os.replace(tmp, src)
        tmp = None
        return f'ok    {old / 1e6:.2f}MB -> {new / 1e6:.2f}MB ({100 * (1 - new / old):.0f}% smaller, {len(before)} pages)'
    finally:
        if tmp and os.path.exists(tmp):
            os.remove(tmp)


if __name__ == '__main__':
    for path in sys.argv[1:]:
        try:
            print(f'{path}: {optimize(path)}')
        except Exception as exc:  # keep going; the original is untouched
            print(f'{path}: skip  ({exc})')
