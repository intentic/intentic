# ios-app

The iOS shell around the hosted editor: a Capacitor app that loads `app.intentic.dev` and adds native push.

`INTENTIC_APP_URL` overrides the address. `www/` holds only the offline page.

## Rules

- Push goes through the platform's relay (`_platform/api/src/push-relay`), because Apple accepts sends only from the app's vendor.
- `ios/` is generated and then patched by `prepare-native.mjs`, which fails if Capacitor's template changes.
- The folder is outside the pnpm workspace. Install it with `npm install` on the Mac that builds it.

## Commands

```sh
cd _editor/ios-app && npm install
npm run cap:add:ios && node scripts/prepare-native.mjs   # once per generated project
npm run cap:sync && npm run cap:open                      # sync plugins, open Xcode
node scripts/icons.mjs                                    # logo from the lotus (needs the root install)
```

## Key files

- [capacitor.config.js](capacitor.config.js): app id, hosted address, webview settings.
- [scripts/prepare-native.mjs](scripts/prepare-native.mjs): push wiring and what a call needs, for a new Xcode project.
- [native/App.entitlements](native/App.entitlements): production push and time-sensitive notifications.
- [www/index.html](www/index.html): the offline page.
