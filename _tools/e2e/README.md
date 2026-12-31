# e2e

Playwright tests that drive the real web app in Chromium, a suite that breaks sandboxes on purpose, and the promo video.

| Folder | What it does |
| --- | --- |
| `signin/` | Sign-in on web and desktop; the platform deploy waits on it |
| `compat/` | Today's editor against the released sandbox |
| `copies/` | One sandbox made like another, by a person pressing Copy |
| `backups/` | A throwaway sandbox's backups over weeks: kept, damaged, shrunken, restored |
| `takeover/` | A lost computer's sandbox run by a second one, and the first one back |
| `faults/` | One thing broken in a throwaway sandbox, and what else stopped |
| `accessibility/` | WCAG checks |
| `access/` | Every screen as each role, expecting no refused request |
| `local-face/` | The desktop app's local file view |
| `mobile/`, `skeletons/`, `alignment/` | Phone layout, loading placeholders, icon alignment |
| `window-sync/`, `promo/` | Floating windows; the product video |

## Rules

- `smoke-signin.mjs`, run after each platform deploy, is the only check against Google's real origin rule.
- The alignment check runs nightly only. Building a screen does not require it.
- The skeleton checks need a running demo dev server, since they read the kit's source from it. A new page or sub-tab goes in `skeletons/surfaces.mts`.
- A fault case says what has to go on. One that fails today says `today: "fails"` with the reason, and passes until it holds; then change its line to `"holds"`.
- A check that holds only with a rebuilt part of the daemon on names the part in `holdsWith`. All of them are on; `--parts none` runs what they replaced.
- Demo-based runs start their own server unless you name one (`A11Y_DEMO_URL`, `ACCESS_DEMO_URL`, `--origin`).

## Key files

- [signin/signin.spec.ts](signin/signin.spec.ts): the sign-in gate.
- [compat/compat.spec.ts](compat/compat.spec.ts): the released sandbox check.
- [faults/run.ts](faults/run.ts): runs the fault cases in [faults/cases](faults/cases).

## Commands

```sh
pnpm e2e:signin       # needs Docker
pnpm e2e:compat
pnpm e2e:copies
pnpm --filter @intentic/e2e e2e:backups --ic <binary>       # needs Docker; its own sandbox and folder, removed after
pnpm --filter @intentic/e2e e2e:takeover --ic <binary> --image <ref> --database <url>   # needs Docker; its own computers, removed after
pnpm e2e:faults       # needs Docker; <case...>, --list, --image <ref>, --checkout, --parts none, --json <file>
pnpm e2e:mobile
pnpm e2e:skeletons --origin=http://127.0.0.1:47146          # a first visit's placeholders
pnpm e2e:skeletons:replay --origin=http://127.0.0.1:47146   # the remembered ones, on every page; --only, --width, --scheme, --shots=<dir>
pnpm e2e:alignment
pnpm e2e:local
```
