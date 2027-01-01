# App recipes

One JSON file for each app with a window that Get apps offers: what it is, where its builds come from, how it starts here and what a run of it showed. It points at the package its maker ships and holds no program.

## Rules

- The schema is [app-recipe.ts](../../../_shared/sandbox-contract/src/schemas/app-recipe.ts), with every field explained. The tests refuse a field it does not have.
- An id is shared with every other source of apps. Spell it as the Windows apps extension's recipes do (`discord`, `vlc`), or one app is listed twice.
- `kind` is `game`, or `store` for one that installs games of its own (Steam, itch). An app needs none.
- `linux.debian` is Debian's package. Only where Debian has none, `linux.vendor` says where its maker keeps the current `.deb`.
- `checked` says what somebody saw in a run, never more. What nobody tried is `untested`.
- Search lists Debian’s other apps as `untested` with the package version when available. A matching recipe always takes precedence.
- A build's `note` is for whoever tries it or changes the recipe next: why it is installed as it is, or what kept it from being tried. The Apps view shows the `note` of a run instead.
- `needs` is what the app is of no use without. It is not a permission: every app can reach all of the sandbox.
- `commands` are the buttons Intentic Browser has on its bar while the app is in front ("New private window"). An app has the ones its own desktop entry lists, so write them only where that lists none or the wrong ones. Each has to open a window: a press opens a tab for it.
- `data` names the home folders a copy to another sandbox takes. Leave it out when they are named after the app.
- `mark.slug` is one [Simple Icons](https://simpleicons.org) has. Without one, put a 72 px picture in `images/`.

## What an app here often needs

| Field | When |
| --- | --- |
| `"args": ["--disable-dev-shm-usage"]` | Chromium and Electron draw through `/dev/shm`, which Docker makes 64 MB. Discord's page died on its sign-in screen there. |
| `"asUser": true` | It will not run as root, or its window stays blank (Slack, Element, ONLYOFFICE). |
| `"also": ["libgtk-3-0t64"]` | Its maker's package installs and never starts for want of a library it does not ask for. |

## Try one

```sh
pnpm --filter @intentic/sandbox test src/native-apps/debian/linux-catalog.test.ts
```

A running sandbox reads them from its image, so a change shows after a rebuild.
