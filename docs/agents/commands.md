# Commands
- `pnpm dev`: electron-vite dev in parallel (`scripts/dev.mjs`): main builds in a worker while the renderer server pre-transforms; a splash shows from the start, then the main window with a skeleton until the app renders
- `pnpm dev -- --server` runs it as a server for other computers; `--connect[=<https origin>]` as a client of one (`docs/remote.md`)
- `pnpm build`: build main/preload/renderer
- `pnpm build --sourcemap --outDir <folder>` at a release's commit: maps for its minified pages. The code equals the packaged code except for the hash in chunk names, so a `page-error` stack's line and column in `diagnostics.log` resolve through the chunk's `.map` (`findEntry` of `SourceMap` in `node:module`)
- `pnpm dist` / `pnpm dist:mac`: the Windows installer / the macOS disk images and update zips, into `release/`
- `pnpm typecheck`: TS type-check all targets
- `pnpm test`: vitest contract tests (`tests/`)
