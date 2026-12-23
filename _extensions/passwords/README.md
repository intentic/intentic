# passwords

The screens of Passwords, your password manager, shown in the desktop app under **This computer**.

The passwords live in [the keyring](../../_devices/keyring) on your computer. This package only draws what it is handed
through a `PasswordsPort`. It is built like an extension but is not one: it has no manifest.

## Rules

- The app knows nothing of Tauri or the keyring. Everything goes through [the port](src/app/port.ts).
- The desktop app may import only `@intentic/ext-passwords/app`.
- No sandbox hosts this app. A sandbox sees only a pointer to a shared secret, under **Secrets**.
- Imported values are sealed on the computer. A CSV the app asked a browser to export is deleted once read.
- Where a password belongs is decided in the contract's
  [keyring-origins.ts](../../_shared/sandbox-contract/src/policy/keyring-origins.ts), not here.

## Key files

- [src/app/PasswordsApp.vue](src/app/PasswordsApp.vue): the app and its states.
- [src/app/port.ts](src/app/port.ts): what a host must implement.
- [src/app/model.ts](src/app/model.ts): categories, filters, search and order.
- [src/app/browsers/](src/app/browsers): bringing in passwords from browsers.
- [src/app/index.ts](src/app/index.ts): the entry the desktop app imports.

```sh
pnpm --filter @intentic/ext-passwords test
pnpm --filter @intentic/ext-passwords typecheck
```
