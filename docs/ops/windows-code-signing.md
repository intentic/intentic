# Windows code signing

Release builds put an Authenticode signature on every Windows binary, from Linux, so Windows can name the publisher and the Microsoft Store accepts the installer.

[`sign-windows.sh`](../../_tools/scripts/build/sign-windows.sh) signs. With `WINDOWS_SIGN_TOOL` unset it does nothing and builds stay unsigned. With it set, `verify-desktop-bundle.sh` fails an unsigned installer. `TAURI_SIGNING_PRIVATE_KEY` is a different key, for updates.

## Signers

| `WINDOWS_SIGN_TOOL` | Key lives in | Variables |
| --- | --- | --- |
| `jsign` | a signing service or hardware token | `WINDOWS_SIGN_STORETYPE`, `_STORE`, `_ALIAS`, `_STOREPASS` |
| `osslsigncode` | a `.pfx` file (old or test certificates only) | `WINDOWS_SIGN_PFX`, `WINDOWS_SIGN_PFX_PASSWORD` |

Both are installed in [`ci-desktop`](../../_tools/ci-desktop/Dockerfile); `jsign` brings a Java runtime of about 90 MB.

## What releases use

Azure Artifact Signing with `jsign`. Microsoft holds the key and issues short-lived certificates, so a timestamp keeps signatures valid.

- Subscription `radarsu`, tenant `radarsugmail.onmicrosoft.com`.
- Account `intentic-signing` in `rg-codesigning` (Poland Central), profile `intentic-public`.
- CI identity: app registration `intentic-github-signing`, trusted through GitHub OIDC for pushes to `main`. There is no client secret; a signing job needs `id-token: write`.
- Identity validation expires **2029-01-13**. Renew it under the account's *Identity validations*.

Repository secrets:

| Secret | Value |
| --- | --- |
| `WINDOWS_SIGN_TOOL` | `jsign` |
| `WINDOWS_SIGN_STORETYPE` | `TRUSTEDSIGNING` |
| `WINDOWS_SIGN_STORE` | `plc.codesigning.azure.net` |
| `WINDOWS_SIGN_ALIAS` | `intentic-signing/intentic-public` |
| `WINDOWS_SIGN_PUBLISHER` | the certificate subject, exactly as Windows shows it |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` | the tenant and app registration |

Outside CI, set `AZURE_CLIENT_SECRET`, or put a token from `az account get-access-token --resource https://codesigning.azure.net` in `WINDOWS_SIGN_STOREPASS`.

## Changing signer

1. Add the new secrets. `release.yml` passes only the `jsign` set; add the `osslsigncode` pair to its `env` blocks yourself, and write the certificate to a file first.
2. Set `WINDOWS_SIGN_PUBLISHER` to the new subject, or the [context menu package](../../_editor/desktop-app/explorer-menu) fails verification.
3. Cut a release. The log shows `==> signed <file>` for each binary.
4. If the Microsoft Store was waiting, run `msstore-publish.yml` at that tag.
