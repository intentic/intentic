// The browser mount's name and the credential-free browser's, in a module of their own so a prompt or an arm can name
// them without pulling the Chromium bring-up in (browser-tools.ts re-exports them).
// `browser` is the one server every sandbox browser is driven through (browser-router.ts): its `account` names whose.
// `web` is the credential-free, in-memory profile (--isolated) a call naming no `account` acts in. It was a server of its
// own until 2026-12-19, and its name stays reserved (contract reserved-servers.ts) since it is now an account name there.

// Router's mount point; the observer keys on this to read a call's `account` arg, not the prefix.
export const ROUTED_BROWSER_SERVER = "browser";
// The credential-free browser's account name on `browser`, and the owner its backend and its X display are keyed under.
export const ANONYMOUS_BROWSER_SERVER = "web";
