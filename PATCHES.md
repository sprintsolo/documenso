# Clara patches for Documenso

This repository is a public fork of [documenso/documenso](https://github.com/documenso/documenso), licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). It holds the source of the patched Documenso builds that Clara runs. Upstream copyright, branding and license notices are kept unchanged.

This branch (`clara/ci`) contains only this file and the image build workflow. The patched source lives on `clara/v<upstream version>` branches and `v<upstream version>-clara.<n>` tags.

## Current release

| Item | Value |
| --- | --- |
| Upstream release | `v2.17.0` (`75330166cc00b29c14399bc2e391e4b4d8080c00`) |
| Patch branch | `clara/v2.17.0` |
| Release tag | `v2.17.0-clara.2` → `03d20cf4` (patches 1–4) |
| Image | `ghcr.io/sprintsolo/documenso:v2.17.0-clara.2@sha256:f607af3403d529f2a01dda6e3e16aee36c24d9e16903e7c68ce77dff3c11f3c9` (linux/amd64) |
| Previous | `v2.17.0-clara.1` → `5a3ecdc7` (patch 1 only) |

The next release tag on any `clara/v*` branch must include every patch below.

## Patches

### 1. Edit signed signature and text fields on click

Commit: `feat(clara): edit signed signature/text fields on click` on `clara/v2.17.0`.

- **Problem:** in the envelope (v2) signing view, clicking a signed signature field or an entered text field cleared it. Changing a value took a clear click plus a second click, and for signatures the sidebar signature had to be edited first.
- **Change:** signed fields open their dialog prefilled with the current value. Sign/Enter overwrites it, Cancel keeps it, and a new Clear button removes it. Unsigned fields behave as before: the saved signature is still inserted directly. Date fields stay prefilled and read only.
- **Fix included:** the signer renderer redrew a field only when `inserted` or `customText` changed, so an overwritten signature stayed on screen. The render cache now also compares the signature value.
- **Test:** `packages/app-tests/e2e/envelopes/envelope-signing-click-to-edit.spec.ts`. On `clara/v2.17.0` the spec was tightened afterwards by a test-only commit, `test(clara): lock cancel, per-field prefill and no-write clicks in click-to-edit e2e` (`995e0c51`). It is part of patch 1: squash it into the product commit when moving to a new upstream release.
- **Files:** `apps/remix/app/utils/field-signing/{signature,text}-field.ts`, `apps/remix/app/components/dialogs/sign-field-{signature,text}-dialog.tsx`, `apps/remix/app/components/dialogs/sign-field-dialog-result.ts`, `apps/remix/app/components/general/envelope-signing/envelope-signer-page-renderer.tsx`, `packages/lib/translations/ko/web.po`.

### 2. Remove upstream workflows (fork hygiene)

Commit: `chore(clara): remove upstream workflows from the fork` on `clara/v2.17.0`.

- **Why:** upstream workflows react to tag pushes (`deploy.yml`), `main`/`release` pushes, pull requests and schedules. Pushing `v2.17.0-clara.1` ran `deploy.yml` once in this fork. It failed at checkout because upstream secrets are absent, and changed nothing. Without workflow files in the patch tree, no upstream workflow can run on patch branches or tags.
- **Change:** deletes `.github/workflows/`. Product code is untouched.

### 3. Backport upstream signature upload zoom and drag

Commits: upstream `9dc83bdb` (#3173), `b8b98f70` (#3408), `fa8a0f98` (#3518), `be09a13a` (#3522), cherry-picked with `-x` onto `clara/v2.17.0` (`89ca5fbe`, `b617ace4`, `857c08ec`, `b16d9579`).

- **Why:** patch 4 builds on the upload tab that upstream rewrote in v2.18.0 (#3173: keep the source image, zoom 0.25–4× and drag, export the frame as shown). The other three are upstream fixes to the same signature pad files (cancelled dialog drafts, undo clearing the pad, presses that start outside the pad).
- **Change:** upstream code as released in v2.18.0–v2.22.0. Not Clara code.
- **Moving to v2.18.0 or later:** drop this patch. Upstream already contains it.

### 4. Uploaded stamps fill their signature field

Commits on `clara/v2.17.0`: `5f669647`, `e81611a9`, `209e9597`, `3d29881c`, `1e530146`, `97a691ba` (product), `60cb07a8`, `03d20cf4` (tests). Squash them into one product commit when moving to a new upstream release.

- **Problem:** an uploaded stamp was stored as the whole 16:7 pad canvas, so a square stamp in a square field rendered at about 35% of the field side. Upstream #3157 reports the same and was closed by #3173, which still exports the 16:7 pad.
- **Change:**
  - The upload frame takes the clicked field's aspect ratio (field size × page size) and the export has exactly that shape. The envelope sidebar uses the recipient's first signature field (falls back to 16:7 until that PDF is loaded). Other screens (profile, signup, v1, direct template) keep 16:7.
  - On upload, the ink bounds (alpha ≥ 10 for transparent images; for opaque images, max channel distance > 40 from the median border colour; lines with fewer than 3 ink pixels ignored; scanned on a copy ≤ 1600 px) set the initial zoom and offset so the ink fills the frame. The source image is not cropped, so zoom and drag still adjust it.
  - Zoom keeps the frame centre fixed. The zoom cap is raised to the initial fill when that exceeds 4×.
  - The v2 field renderer scales image signatures up as well as down (`render-signature-field.ts`), so the cropped stamp fills the field on screen and in the sealed PDF. Drawn signatures are larger than their fields and render unchanged (pixel-compared).
  - The draw tab redraws a stored image without distorting it, so reopening a signed stamp keeps its shape.
  - Korean strings for the upload tab.
- **Not changed:** white backgrounds stay opaque, no pinch zoom, v1 and legacy PDF inserters untouched.
- **Test:** `packages/lib/universal/stamp-fit.test.ts` (vitest) and `packages/app-tests/e2e/envelopes/envelope-signing-stamp-fill.spec.ts` (square and wide transparent PNG, white JPEG, sidebar frame, reopen, `/embed/sign`).
- **Files:** `packages/lib/universal/stamp-fit.ts`, `packages/lib/universal/field-renderer/render-signature-field.ts`, `packages/lib/client-only/providers/envelope-render-provider.tsx`, `packages/ui/primitives/signature-pad/{signature-pad,signature-pad-dialog,signature-pad-upload,signature-pad-draw}.tsx`, `apps/remix/app/components/general/envelope-signing/{envelope-signer-form,envelope-signer-page-renderer}.tsx`, `apps/remix/app/components/general/pdf-viewer/{pdf-viewer,envelope-pdf-viewer}.tsx`, `apps/remix/app/components/dialogs/sign-field-signature-dialog.tsx`, `apps/remix/app/utils/field-signing/signature-field.ts`, `packages/lib/translations/ko/web.po`.

## Moving to a new upstream release

1. Create `clara/v<new>` from the upstream tag `v<new>`.
2. Cherry-pick patch 2 (workflow removal) **first**, then each product patch, and resolve conflicts. Never push a tag whose tree still contains upstream workflows.
3. Run `npm run typecheck -w @documenso/remix`, the patch e2e specs (`envelope-signing-click-to-edit.spec.ts`, `envelope-signing-stamp-fill.spec.ts`) and `npm run test -w @documenso/lib -- universal/stamp-fit.test.ts` against a local build.
4. Tag `v<new>-clara.1`, then run the **Clara image** workflow with that tag.
5. Pin the printed `DOCUMENSO_IMAGE=…@sha256:…` line in the deployment, and update this file.

## Fork policy

- Upstream workflows are removed from patch branches (patch 2) and absent from the default branch `clara/ci`. Only **Clara image** runs.
- Do not push `main` or create a `release` branch in this fork: their trees still carry upstream workflows.
- Images are built for `linux/amd64` only, without upstream telemetry credentials.
