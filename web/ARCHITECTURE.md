# COMP5331 Web Portal Architecture

The GitHub Pages application (`web/`) is decoupled into single-responsibility layers so collaborators can edit course data, D3 graphs, or UI views independently without touching unrelated code. Zero PDFs or PPTs are duplicated: `vite.config.ts` mounts git-tracked materials directly from `../Slides`, `../Exams`, `../Hw`, and `../Inclass`.

## Directory Layout

```text
web/
├── public/
│   └── slide-steps/           # Vector animation-step PDFs (<stem>.steps.pdf)
├── scripts/
│   ├── optimize_pdfs.py       # Lossless, verified PDF shrink (dedupe + recompress + linearize)
│   ├── syncSolutions.mjs      # Auto-links newly added solution PDFs & locates Q1..Qn pages
│   └── validateData.mjs       # Integrity check (`npm run validate`)
└── src/
    ├── main.ts                # App bootstrap & global keyboard shortcuts
    ├── types/
    │   └── course.ts          # Domain TypeScript interfaces
    ├── data/
    │   ├── courseData.json    # Single source of truth (chapters, topics, decks, sets, questions)
    │   └── repository.ts      # O(1) indexed queries, filtering & global search
    ├── state/
    │   ├── store.ts           # Central reactive AppState & actions
    │   └── router.ts          # Two-way URL hash routing (#explorer, #archive, #slides)
    ├── services/
    │   └── pdfRenderer.ts     # PDF.js worker, LRU bitmap cache & neighbor pre-warming
    ├── graphs/
    │   ├── graphKit.ts        # Shared camera (framing, Esc return), collision-free labels, source glyphs
    │   ├── knowledgeGraph.ts  # D3 3-row Morandi knowledge graph + topic question satellites
    │   ├── combinedGraph.ts   # D3 Overview (years <-> chapters); pulls linked nodes beside a selection
    │   └── questionGraph.ts   # D3 By-year graph (years, papers, questions)
    ├── components/
    │   ├── topbar.ts          # Persistent header, view switcher & instant search dropdown
    │   ├── graphInspector.ts  # Overview, year, chapter, topic & inline PDF study drawer
    │   ├── pdfReaderPane.ts   # Resizable high-res Question / Solution / Scan PDF reader
    │   ├── slidingPill.ts     # FLIP sliding pill indicator for tabs & segmented controls
    │   ├── splitter.ts        # Wide-range resizable split-pane controller
    │   └── icons.ts           # Optical 14px inline SVG icon set
    ├── views/
    │   ├── explorerView.ts    # Unified D3 Explorer (Total overview default + By topic + By year)
    │   ├── archiveView.ts     # Graph-free Paper Archive (Questions, Full papers, Topic matrix)
    │   └── slidesView.ts      # Lecture Slides + Left/Right page & Up/Down animation player
    └── styles/
        ├── tokens.css         # Design tokens, palette, typography & motion curves
        ├── controls.css       # Unified 34px buttons, selects, steppers & segmented tabs
        └── layout.css         # Workspace split grids, stages & responsive breakpoints
```

## Commands

- `npm run dev`: Start local Vite server (`http://localhost:5173`)
- `npm run validate`: Validate all IDs, slide ranges, and repository PDF paths in `courseData.json`
- `npm run build`: Type-check, bundle static site, and mount tracked repo materials into `dist/`
- `python web/scripts/optimize_pdfs.py <pdfs...>`: Losslessly shrink newly added PDFs (needs `pikepdf`; see the script header). Every page and animation step is kept, and a file is replaced only if it renders pixel-identical
