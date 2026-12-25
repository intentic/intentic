import { insidePath, page, topPath } from "@intentic/sandbox-contract/app-routes";

// WHERE THE BROWSER'S STRIP SENDS A SANDBOX'S PAGE. Written with no route of its own to read: that page is another document,
// the hosted editor, which goes there itself (router/shellGates.ts `openNamedSandbox`).

/** A sandbox, on the view the one before it was on; the app builds the same one (its browser/editor.rs `path_of`). */
export const sandboxPath = (id: string): string => `/?${new URLSearchParams({ sandbox: id }).toString()}`;

/** Its settings; a guest, who has none there, is sent on to what they may see (lib/routes/guestPaths.ts). */
export const sandboxSettingsPath = (id: string): string => insidePath(id, page.sandboxSettings());

/** Where somebody signs in, and is Intentic's from then on, this browser's strip with them. */
export const SIGN_IN_PATH = topPath(`login`);
