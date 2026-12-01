# Yunshu v0.3.0 Phase D — Life Horizon Goals Gallery

- **Date**: 2026-12-01
- **Branch**: `wt/v03-goals-vision` (base `main` @ `09c7335`)
- **Scope**:
  - `web/src/lib/goal-vision-presets.ts` (new)
  - `web/src/lib/goal-vision-presets.test.ts` (new)
  - `web/src/components/yunshu/goal/GoalVisionCover.tsx` (new)
  - `web/src/components/yunshu/goal/GoalFormDialog.tsx`
  - `web/src/pages/Goals.tsx`
  - `docs/v03-life-horizon-goals-2026-12-01.md`

## What Changed

### 1. Offline Curated Visual Presets & Local Persistence (`web/src/lib/goal-vision-presets.ts`)
- Added **6 curated offline editorial SVG scenes** encoded as `data:image/svg+xml` data URLs (zero external network/CDN calls, crisp at any DPI, all palette values kept inside `goal-vision-presets.ts` as `hsl(...)` with zero `#hex` in `.tsx`):
  1. `kyoto-autumn` — 京都秋枫 · 旅途（旅行/出游目标默认推荐，含「春节前出游」）
  2. `hokkaido-snow` — 北海道雪原 · 冬旅
  3. `iceland-coast` — 冰岛海岸 · 远行
  4. `warm-home` — 晨光居所 · 首套房（购房/安家目标默认推荐）
  5. `open-road` — 旷野公路 · 新能源出行（购车/出行目标默认推荐）
  6. `craft-desk` — 极简书房 · 装备与成长（设备/学习/个人成长默认推荐）
- Added dataset- and goal-scoped local persistence (`loadGoalVision`, `saveGoalVision`, `updateGoalVision`, `addInspirationPhoto`, `removeInspirationPhoto`, `clearGoalVision`, `subscribeGoalVision`) plus an async `GoalVisionRepository` interface (`createLocalGoalVisionRepository`) ready for Phase B SQLite `Attachments` backing.
- Added client-side raster image validation and canvas proportional compression (`compressImageToDataUrl`, `extractImageFile`, `fitWithin`) supporting `⌘V` paste, drag-and-drop, and file upload (PNG/JPG/WebP, WebP with JPEG fallback).

### 2. Editorial Cover & Inspiration Studio (`web/src/components/yunshu/goal/GoalVisionCover.tsx`)
- `GoalVisionCover` renders a 16:10 `<img loading="lazy" decoding="async">` cover frame inside `GoalCard` / `PersistedGoalCard` with:
  - Clean framing without overlaid frosted-glass pill clutter or bottom caption strips;
  - Smooth `scale(1.025)` hover zoom (`duration-200 ease-out`) respecting `prefers-reduced-motion`;
  - Hover/keyboard-focus corner trigger (`更换画面 / 灵感图集`) opening a `size="lg"` dialog to pick among the 6 curated presets, paste a screenshot via `⌘V`, drop/select local photos, edit the 1-line「愿景宣言」(`motto`), and manage the「灵感图集」with an inline lightbox viewer.
- `GoalVisionFormField` provides a compact cover preset strip, photo upload/`⌘V` paste, and 1-line `motto` field inside `GoalFormDialog`.

### 3. Narrative Polish & Integration (`web/src/pages/Goals.tsx`, `web/src/components/yunshu/goal/GoalFormDialog.tsx`)
- Removed engineering jargon (`(plan-coordinate-v1)`, `Go 实时只读计算，不落库`, `死线不能动`) and refined subtitles/copy in `Goals.tsx` to read as a calm personal life & wealth studio.
- Rendered `GoalVisionCover` at the top of `GoalCard` and `PersistedGoalCard`, and displayed `vision.motto` calmly beneath the goal title when set, preserving all existing `data-testid` attributes, progress rings, slider simulations, and edit/archive dropdowns.
- Extended `GoalFormDialog` to persist vision cover and motto on goal creation and support vision-only updates on edit.

## Verification Results

- `node tools/gate/contracts/hex.mjs` → `[OK] hex`
- `node tools/gate/contracts/visual.mjs` → `[OK] visual`
- `cd web && bun run typecheck` → exit 0
- `cd web && bun test` → all tests pass including 9 tests (110 expects) in `src/lib/goal-vision-presets.test.ts`
- `cd web && bun run build:web` → exit 0 (`Goals` chunk built cleanly)
- `node tools/a11y-audit.mjs` (light) → `ALL_9_ROUTES_PASS`, `staticColors=0`
- `node tools/a11y-audit.mjs --dark` (dark) → `ALL_9_ROUTES_PASS`, `staticColors=0`
- `node tools/layout-audit.mjs` → `LAYOUT_AUDIT_PASS`
- `node tools/mobile-audit.mjs` → `MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)`
