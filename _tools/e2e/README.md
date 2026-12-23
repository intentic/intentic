# e2e

Playwright tests that drive the real web app in Chromium, plus screenshots and the promo video.

| Folder | What it does |
| --- | --- |
| `signin/` | Sign-in on web and desktop; the platform deploy waits on it |
| `compat/` | Today's editor against the released sandbox |
| `specs/` | The browser against a full local stack |
| `accessibility/` | WCAG checks |
| `access/` | Every screen as each role, expecting no refused request |
| `local-face/` | The desktop app's local file view |
| `mobile/`, `skeletons/`, `alignment/` | Phone layout, loading placeholders, icon alignment |
| `window-sync/`, `promo/` | Floating windows; the product video |

## Rules

- Sign-in in the browser tier is faked with a seeded cookie. `smoke-signin.mjs`, run after each platform deploy, is the only check against Google's real origin rule.
- The alignment check runs nightly only. Building a screen does not require it.
- A new accepted finding in `accessibility/baseline.json` needs a note saying why.
- The skeleton checks need a running demo dev server, since they read the kit's source from it. A new page or sub-tab goes in `skeletons/surfaces.mts`.
- Demo-based runs start their own server unless you name one (`A11Y_DEMO_URL`, `ACCESS_DEMO_URL`, `--origin`).

## Key files

- [stack.ts](stack.ts): origins, ports, seeded rows and the cookie.
- [global-setup.ts](global-setup.ts): starts the stack.
- [playwright.config.ts](playwright.config.ts): the browser tier.
- [signin/signin.spec.ts](signin/signin.spec.ts): the sign-in gate.
- [compat/compat.spec.ts](compat/compat.spec.ts): the released sandbox check.

## Commands

```sh
pnpm e2e:signin       # needs Docker
pnpm e2e:compat
pnpm e2e:browser      # SANDBOX_E2E_IMAGE picks the sandbox image
pnpm e2e:mobile
pnpm e2e:skeletons --origin=http://127.0.0.1:47146          # a first visit's placeholders
pnpm e2e:skeletons:replay --origin=http://127.0.0.1:47146   # the remembered ones, on every page; --only, --width, --scheme, --shots=<dir>
pnpm e2e:alignment
pnpm e2e:local
```
