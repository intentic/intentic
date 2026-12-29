// webext: the user's own browser (the `webext` capability's live half)
// Named imports rather than the `z` namespace: this module is bundled into the browser extension, where the
// namespace keeps zod's 60 locales (~250 kB) that the bundler can otherwise drop. _devices/webext/scripts/size-budget.mjs holds the ceiling.
import { array, boolean, enum as zEnum, literal, number, object, string, union } from "zod";
import type * as z from "zod";
// The card's switches, here rather than in capabilities.ts because the extension bundles this module and would
// otherwise ship every other capability's schema to the store.
// The sibling of `host`, not an arm of it, since it's already signed in as the person, with their passkeys and SSO.
// Which sites the agent may touch lives in Chrome's own host permissions, not here; every switch is enforced in the
// extension, never checked on the daemon side.
const webextScope = zEnum(["on", "off"]);
export const WebExtScopesSchema = object({
    // The floor of usefulness, defaults on; off, the connection is inert and the card says so.
    read: webextScope.default("on"),
    // On by default, unlike a device's `control`: driving the page is what this connector is for, not a last resort.
    act: webextScope.default("on"),
    // Off by default: the one read nothing here bounds, since it captures whatever pixels the window shows, not just
    // granted frames.
    screenshot: webextScope.default("off"),
    // Off by default: the only switch here that copies a credential rather than borrowing the browser holding it.
    cookies: webextScope.default("off"),
    // Off by default: the one switch whose effect outlives the turn. A script the person installs runs on every visit to
    // its sites, with the sandbox offline too, so it is a standing grant rather than an action (webext userscripts/).
    // Each install still needs the person's click in the extension, and the browser's own "Allow User Scripts".
    scripts: webextScope.default("off"),
    // "sensitive" (default) prompts only for a password, payment or delete action; "always" prompts every action,
    // "never" trusts the owner to watch.
    confirm: zEnum(["sensitive", "always", "never"]).default("sensitive"),
});
export type WebExtScopes = z.infer<typeof WebExtScopesSchema>;
// What a tool behind a switch that is off answers, in one shape for every browser: it names the control as the card does,
// so the person knows which to turn on.
const SWITCHES = {
    read: "Read the page",
    act: "Click and type",
    screenshot: "Take screenshots",
    cookies: "Hand sessions to the sandbox",
    scripts: "Run scripts it writes",
} as const;
export type WebExtSwitch = keyof typeof SWITCHES;
export const webextSwitchedOff = (scope: WebExtSwitch): string =>
    `Refused: "${SWITCHES[scope]}" is switched off for this browser. Turn it on in its capability card to allow this.`;
// An open slug (chrome, firefox), like a host's `platform`: a new browser family needs no daemon release.
export const WebExtConfigSchema = WebExtScopesSchema.extend({ platform: string().min(1) });
export type WebExtConfig = z.infer<typeof WebExtConfigSchema>;
// origin is Chrome's own match pattern string for the grant, the same one the extension requested and the browser shows
// in its settings; mode is the extension's own read/act narrowing, which Chrome has no concept of.
export const WebExtGrantSchema = object({
    origin: string(),
    mode: zEnum(["read", "act"]),
});
export type WebExtGrant = z.infer<typeof WebExtGrantSchema>;
// What a connected browser reports about itself: mirrors DeviceFacts, adding exactly which sites it may touch right now.
export const WebExtFactsSchema = object({
    // How a person would name it: "Chrome 141 on Windows".
    browser: string(),
    // Count only; the list is a separate tool call and changes too often to show here.
    tabs: number(),
    // Live from the browser's permission store; a grant revoked in Chrome is not reflected until re-read.
    grants: array(WebExtGrantSchema),
    // Kill switch from the extension's popup; true means every tool refuses and reports why.
    paused: boolean(),
    // The optional procedures this build answers (`loopback-catch`); strings, so a newer build's never fails a read.
    // Absent from a build older than the field, which answers none of them.
    features: array(string()).optional(),
});
export type WebExtFacts = z.infer<typeof WebExtFactsSchema>;
// In `features` when this browser can run scripts the agent writes: the extension holds the optional `userScripts`
// permission and the person turned on the browser's own "Allow User Scripts" for it. Absent, the script tools refuse
// with what the person has to turn on.
export const WEBEXT_USER_SCRIPTS_FEATURE = "user-scripts";
export const WebExtSummarySchema = object({
    // id is the capability id and the prefix of its tools (mcp__<id>__click).
    id: string(),
    platform: string().min(1),
    online: boolean(),
    // Extension build version; an old build looks outdated rather than missing a tool.
    version: string().optional(),
    // Epoch ms of the last socket connection; absent after a restart rather than stale.
    lastSeen: number().optional(),
    facts: WebExtFactsSchema.optional(),
});
export type WebExtSummary = z.infer<typeof WebExtSummarySchema>;
export const WebExtsListSchema = object({ browsers: array(WebExtSummarySchema) });
// A credential: sent via the extension's own HTTPS request (webextSessionUrl), never the socket, since socket answers
// land in the model's context as MCP results; never logged or stored outside the target profile's cookie store.
export const WebExtCookieSchema = object({
    name: string(),
    value: string(),
    // Chrome's exact stored spelling, leading dot included; rewriting it breaks recognition by the target.
    domain: string(),
    path: string(),
    // Epoch seconds (Chrome's unit); absent means a session cookie that dies with the receiving browser.
    expires: number().optional(),
    httpOnly: boolean(),
    secure: boolean(),
    sameSite: zEnum(["Strict", "Lax", "None"]),
});
export type WebExtCookie = z.infer<typeof WebExtCookieSchema>;
export const WebExtSessionImportSchema = object({
    // The `browser`-kind capability whose profile receives this; must already exist in the roster.
    account: string().min(1),
    // Site of origin, shown to the owner only; each cookie carries its own domain for placement.
    origin: string().min(1),
    // Ceiling, not a real limit: past this many cookies for one domain the caller misused the tool.
    cookies: array(WebExtCookieSchema).min(1).max(300),
});
export type WebExtSessionImport = z.infer<typeof WebExtSessionImportSchema>;

// A page the person opened in this sandbox from Intentic Browser (webextPageUrl): it comes up in their own window of the
// sandbox's browser. `cookies` is their sign-in for that page's site, there only where they said so; the sandbox takes none
// the page's own host would not be sent.
export const WebExtPageSchema = object({
    url: string().min(1).max(8192),
    cookies: array(WebExtCookieSchema).max(300).optional(),
});
export type WebExtPage = z.infer<typeof WebExtPageSchema>;
export const WebExtPageAnswerSchema = object({
    ok: boolean(),
    // Why it did not open, for the person; never a cookie's name or value.
    message: string().optional(),
});
export type WebExtPageAnswer = z.infer<typeof WebExtPageAnswerSchema>;

// Lends a sandbox session to the person's own browser for passkeys, hardware 2FA, or device-checked SSO that remote
// driving cannot satisfy; same HTTPS-not-socket rule as the import above.
export const WebExtSessionExportSchema = object({
    // The `browser`-kind capability to lend from; named from the roster the agent can already read.
    account: string().min(1),
    // Registrable domain only; lending the whole profile would over-grant every account it holds.
    domain: string().min(1),
});
export type WebExtSessionExport = z.infer<typeof WebExtSessionExportSchema>;

export const WebExtSessionExportResultSchema = object({
    ok: boolean(),
    // Read by both the owner and the agent; never contains a cookie name or value.
    message: string(),
    // Read only by the extension, written straight into this browser's cookie store.
    cookies: array(WebExtCookieSchema).optional(),
});
export type WebExtSessionExportResult = z.infer<typeof WebExtSessionExportResultSchema>;

// The extension collecting a secret it was handed a ticket to type (webextSecretUrl): the ticket, and the page it is
// about to type into, which the daemon's host guard judges. The value never rides a request, only the answer.
export const WebExtSecretRequestSchema = object({
    ticket: string().min(1),
    url: string().min(1),
    // A password input or any other text field, which an approval card names.
    field: zEnum(["password", "text"]),
});
export type WebExtSecretRequest = z.infer<typeof WebExtSecretRequestSchema>;

// The value for that one field, read only by the extension and written straight into the page; or the sentence why
// not, which reaches the agent as the tool's refusal.
export const WebExtSecretAnswerSchema = union([object({ ok: literal(true), value: string() }), object({ ok: literal(false), message: string() })]);
export type WebExtSecretAnswer = z.infer<typeof WebExtSecretAnswerSchema>;

// What the sandbox answers a stored picture, video or file (webextMediaUrl): where it now is, as the agent reads it,
// with its size and type; or the sentence why it was not stored, which reaches the agent as the tool's refusal.
export const WebExtMediaAnswerSchema = union([
    object({ ok: literal(true), path: string(), bytes: number(), mimeType: string() }),
    object({ ok: literal(false), message: string() }),
]);
export type WebExtMediaAnswer = z.infer<typeof WebExtMediaAnswerSchema>;

// What the sandbox answers each part of a file the person sends here from their downloads (webextDownloadUrl): with the
// last, where in the workspace the file now is; or the sentence why it was not taken, which the person reads.
export const WebExtDownloadAnswerSchema = union([
    object({ ok: literal(true), path: string().optional() }),
    object({ ok: literal(false), message: string() }),
]);
export type WebExtDownloadAnswer = z.infer<typeof WebExtDownloadAnswerSchema>;

// What a person's own session here gives their browser to send one download with, where the two are not connected: the
// bearer of that door in place of a connected browser's token, for that one upload.
export const WebExtDownloadPassSchema = object({ pass: string(), expiresAt: number() });
export type WebExtDownloadPass = z.infer<typeof WebExtDownloadPassSchema>;

// (2026-12-15) What a paired browser is told about the sandbox it serves (webextPresentationUrl), so its popup can show
// the sandbox the way the app's switcher does: what the owner calls it and its logo, an image data URL. Both null until
// the sandbox has heard them from the platform once (its GET /system/presentation copy, which only members may read).
export const WebExtPresentationSchema = object({ name: string().nullable(), image: string().nullable() });
export type WebExtPresentation = z.infer<typeof WebExtPresentationSchema>;

// The extension collecting a sandbox file for a page's file input (webextFileUrl): the ticket the daemon added to the
// `upload_file` call, and nothing else. The bytes come back as the answer's body, the file's name in its
// `x-intentic-name` header; a refusal comes back as `{ ok: false, message }`.
export const WebExtFileRequestSchema = object({ ticket: string().min(1) });
export type WebExtFileRequest = z.infer<typeof WebExtFileRequestSchema>;
export const WebExtFileRefusalSchema = object({ ok: literal(false), message: string() });
export type WebExtFileRefusal = z.infer<typeof WebExtFileRefusalSchema>;
