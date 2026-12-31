# e2e

Playwright tests that drive the real web app in Chromium, plus the promo video.

| Folder | What it does |
| --- | --- |
| `signin/` | Sign-in on web and desktop; the platform deploy waits on it |
| `compat/` | Today's editor against the released sandbox |
| `copies/` | One sandbox made like another, by a person pressing Copy |
| `backups/` | A throwaway sandbox's backups over weeks: kept, damaged, shrunken, restored |
| `accessibility/` | WCAG checks |
| `access/` | Every screen as each role, expecting no refused request |
| `local-face/` | The desktop app's local file view |
| `mobile/`, `skeletons/`, `alignment/` | Phone layout, loading placeholders, icon alignment |
| `window-sync/`, `promo/` | Floating windows; the product video |

## Rules

- `smoke-signin.mjs`, run after each platform deploy, is the only check against Google's real origin rule.
- The alignment check runs nightly only. Building a screen does not require it.
- The skeleton checks need a running demo dev server, since they read the kit's source from it. A new page or sub-tab goes in `skeletons/surfaces.mts`.
- Demo-based runs start their own server unless you name one (`A11Y_DEMO_URL`, `ACCESS_DEMO_URL`, `--origin`).

## Key files

- [signin/signin.spec.ts](signin/signin.spec.ts): the sign-in gate.
- [compat/compat.spec.ts](compat/compat.spec.ts): the released sandbox check.

## Commands

```sh
pnpm e2e:signin       # needs Docker
pnpm e2e:compat
pnpm e2e:copies
pnpm --filter @intentic/e2e e2e:backups --ic <binary>       # needs Docker; its own sandbox and folder, removed after
pnpm e2e:mobile
pnpm e2e:skeletons --origin=http://127.0.0.1:47146          # a first visit's placeholders
pnpm e2e:skeletons:replay --origin=http://127.0.0.1:47146   # the remembered ones, on every page; --only, --width, --scheme, --shots=<dir>
pnpm e2e:alignment
pnpm e2e:local
```
