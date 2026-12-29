import { escapeRegExp } from "@intentic/base/escape";

// Whether a file's text actually holds a credential, the fact command-classes.ts's path table can only guess at from a
// name. Pure over the text (no fs, no config), so it stays testable and works where there's no filesystem. Biased
// toward yes: a false positive costs one card, a false negative un-gates a real credential read.

// A key naming a credential (a suffix match) plus its value; the separator can't cross a line.
const CREDENTIAL_ASSIGNMENT =
    /(?:auth[_-]?token|access[_-]?token|refresh[_-]?token|api[_-]?key|access[_-]?key|secret[_-]?key|client[_-]?secret|private[_-]?key|passwo?rd|passphrase|credentials?|secret|token|bearer)["']?[ \t]*[:=][ \t]*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"',;}\n]*))/gi;

// Values that aren't credentials despite the key: empty, a template, or deferring to an env var or reference.
const PLACEHOLDER =
    /^(?:\$\{?[\w:.-]+\}?|\{\{[^}]*\}\}|<[^>]*>|%\w+%|x{3,}|\*{3,}|\.{3,}|…|(?:your|my|our|the)[-_\s].*|change[-_]?me|replace[-_]?(?:me|this|with)|todo|tbd|fixme|none|null|nil|undefined|true|false|example|placeholder|redacted|dummy|sample|test|fake|secret|password|token|value|here)$/i;

// Shorter than any credential a service issues; clears dev-compose defaults like POSTGRES_PASSWORD=dev.
const MIN_VALUE = 6;

// Credentials recognisable without a key: issuer-prefixed tokens, PEM/PuTTY headers, a URL's userinfo password. Each one
// already masked is excluded (a header followed by the mask, a `***@` userinfo), so masked text never reads as holding a
// credential: the share page masks with this table and the public outbox then sniffs it with the same one.
// A shared link in a message or the share-links command's output grants access to a different copy.
const SHARE_LINK_KEY = /(\/s\/[A-Za-z0-9_-]{16,64}\/?#)[A-Za-z0-9_-]{43}/u;
const STRUCTURAL_SHAPES = [
    SHARE_LINK_KEY,
    // A header followed by a body line (base64 or a `Proc-Type:` header) or nothing at all, the way a read cut short ends;
    // lines split by newlines or by `\n` escapes, as a key inside JSON is.
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?=(?:\s|\\[nr])*(?:$|[A-Za-z0-9+/]{4}|[A-Za-z-]+:))/,
    /PuTTY-User-Key-File-\d:(?![ \t]*\*\*\*)/,
    // scheme://user:password@host; a DSN's bare key@host (no colon) or an already-masked ***@ userinfo is excluded.
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:(?!\*+@)[^\s/@]{3,}@/i,
];

// An issuer's literal prefix and the regex source of the body it mints after it.
export interface CredentialIssuer {
    readonly prefix: string;
    readonly body: string;
}

// Credentials that name their own issuer. Kept as data, not regexes, so the terminal filter's copy
// (CREDENTIAL_ISSUERS in _sandbox/output-cleaners/src/short-secrets.mjs, builtins only, so it cannot import this) can be
// compared entry by entry: the daemon's src/secrets/terminal-masking-parity.test.ts fails the moment the two part. Only
// the whole shape counts here, never the prefix alone: the outbox reads text nobody said holds a credential, where a
// bare `sk-` in prose is not one. The terminal side also takes the prefix alone beside a credential-shaped name, where
// the name already said so.
export const CREDENTIAL_ISSUERS: readonly CredentialIssuer[] = [
    { prefix: "npm_", body: "[A-Za-z0-9]{30,}" },
    { prefix: "ghp_", body: "[A-Za-z0-9]{20,}" },
    { prefix: "gho_", body: "[A-Za-z0-9]{20,}" },
    { prefix: "ghu_", body: "[A-Za-z0-9]{20,}" },
    { prefix: "ghs_", body: "[A-Za-z0-9]{20,}" },
    { prefix: "ghr_", body: "[A-Za-z0-9]{20,}" },
    { prefix: "github_pat_", body: "[A-Za-z0-9_]{50,}" },
    { prefix: "glpat-", body: "[A-Za-z0-9_-]{16,}" },
    { prefix: "xoxa-", body: "[A-Za-z0-9-]{10,}" },
    { prefix: "xoxb-", body: "[A-Za-z0-9-]{10,}" },
    { prefix: "xoxo-", body: "[A-Za-z0-9-]{10,}" },
    { prefix: "xoxp-", body: "[A-Za-z0-9-]{10,}" },
    { prefix: "xoxr-", body: "[A-Za-z0-9-]{10,}" },
    { prefix: "xoxs-", body: "[A-Za-z0-9-]{10,}" },
    { prefix: "sk-", body: "[A-Za-z0-9_-]{20,}" },
    { prefix: "pk-", body: "[A-Za-z0-9_-]{20,}" },
    { prefix: "rk-", body: "[A-Za-z0-9_-]{20,}" },
    { prefix: "sk_live_", body: "[A-Za-z0-9]{16,}" },
    { prefix: "rk_live_", body: "[A-Za-z0-9]{16,}" },
    { prefix: "AKIA", body: String.raw`[0-9A-Z]{16}\b` },
    { prefix: "ASIA", body: String.raw`[0-9A-Z]{16}\b` },
    { prefix: "AIza", body: String.raw`[0-9A-Za-z_-]{35}\b` },
    { prefix: "ya29.", body: "[0-9A-Za-z_-]{20,}" },
    { prefix: "hf_", body: "[A-Za-z0-9]{30,}" },
    { prefix: "dop_v1_", body: "[a-f0-9]{60,}" },
    { prefix: "shpat_", body: "[a-fA-F0-9]{32,}" },
    // SendGrid: a key id and its secret, dot-separated.
    { prefix: "SG.", body: String.raw`[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}` },
    // A JWT: three base64url segments, the first two of which decode from `{"` and so always begin `eyJ` and `ey`.
    { prefix: "eyJ", body: String.raw`[A-Za-z0-9_-]{9,}\.ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*` },
    // A sandbox's reachability grant (protocol/ingress-contract.ts), either version: whoever holds it can take the sandbox's
    // public address, for as long as the sandbox exists. Its payload is JSON, so it always begins `eyJ`.
    { prefix: "ig1.", body: String.raw`eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}` },
    { prefix: "ig2.", body: String.raw`eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}` },
];
export const CREDENTIAL_ISSUER_PREFIXES: readonly string[] = CREDENTIAL_ISSUERS.map(({ prefix }) => prefix);

// Starts where no word or kebab-case word runs into it: `task-sk-runner-config-file` is a name, not a key. The other
// side builds its patterns the same way.
const ISSUED_TOKENS = CREDENTIAL_ISSUERS.map(({ prefix, body }) => new RegExp(String.raw`(?<![\w-])${escapeRegExp(prefix)}${body}`));

// An opaque bearer credential, which names no issuer: the scheme word, then an RFC 6750 token holding a letter and a
// digit and longer than prose puts after "Bearer" (`Bearer <token>`, `Bearer YOUR_TOKEN`, an already-masked `***`).
const BEARER_VALUE = String.raw`(?=[\w.~+/-]*\d)(?=[\w.~+/-]*[A-Za-z])[\w.~+/-]{16,}=*`;
const BEARER_TOKEN = new RegExp(String.raw`\bBearer[ \t]+${BEARER_VALUE}`, "i");

const TOKEN_SHAPES = [...STRUCTURAL_SHAPES, BEARER_TOKEN, ...ISSUED_TOKENS];

// Deferred references, stripped first: unstripped, each reads as a credential twice over.
const DEFERRED_VALUE = /\{\{[^}\n]*\}\}|\$\{[^}\n]*\}/g;

// The self-identifying half of the detector: only shapes that name their own issuer or structure, never a key=value
// guess. For text that is not known to be a credential file, where precision matters more than recall: the public
// outbox sniffs published files with this, and a minified bundle's `apiKey:process.env.API_KEY` must not refuse it.
export const holdsCredentialToken = (text: string): boolean => TOKEN_SHAPES.some((pattern) => pattern.test(text));

// Does this file's text hold something worth a card? Handed the whole file; the caller decides how much of a large one
// to read.
export const holdsCredentialMaterial = (file: string): boolean => {
    const text = file.replace(DEFERRED_VALUE, "");
    if (holdsCredentialToken(text)) {
        return true;
    }
    for (const match of text.matchAll(CREDENTIAL_ASSIGNMENT)) {
        const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
        if (value.length >= MIN_VALUE && !PLACEHOLDER.test(value)) {
            return true;
        }
    }
    return false;
};

// What a masked credential reads as; the detectors above skip it wherever it stands in for a value.
export const CREDENTIAL_MASK = "***";
const MASK = CREDENTIAL_MASK;

// The g twins, built once: the tables above skip g since `test` wants none, but replace/replaceAll demands one.
const globally = (patterns: readonly RegExp[]): readonly RegExp[] => patterns.map((pattern) => new RegExp(pattern.source, `${pattern.flags}g`));
const ISSUED_TOKENS_G = globally(ISSUED_TOKENS);
const CREDENTIAL_ASSIGNMENT_G = new RegExp(CREDENTIAL_ASSIGNMENT.source, CREDENTIAL_ASSIGNMENT.flags);

// Already masked, so masking twice changes nothing.
const MASKED_NEXT = String.raw`(?!(?:\s|\\[nr])*\*\*\*)`;
// One armored body line after a newline or a `\n` escape: a whole line of base64 (ended by the line or by the string or
// markup quoting it, never by more words), or a `Proc-Type: 4,ENCRYPTED` style header.
const ARMOR_LINES = String.raw`(?:(?:\s|\\[nr])+(?:[A-Za-z-]+:[^\n\\]*|[A-Za-z0-9+/=]+(?=[ \t]*(?:[\r\n"'\`<>,;})\]]|\\[nr]|$))))*`;
// The shapes that mask to something else: a PEM keeps its header and footer, its body masked through to the matching
// footer, or through its last body line when the text was cut short before one; a PuTTY key keeps its first line's
// label; a URL keeps scheme, user and host.
const PRIVATE_KEY_BLOCK = new RegExp(
    String.raw`(-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY( BLOCK)?-----)${MASKED_NEXT}(?:[\s\S]*?(-----END \2PRIVATE KEY\3-----)|${ARMOR_LINES})`,
    "g",
);
const PUTTY_KEY = new RegExp(String.raw`(PuTTY-User-Key-File-\d:)${MASKED_NEXT}[^\n\\]*${ARMOR_LINES}`, "g");
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)(?!\*+@)[^\s/@]{3,}@/gi;
const BEARER_TOKEN_G = new RegExp(String.raw`(\bBearer[ \t]+)${BEARER_VALUE}`, "gi");

// The truncated opener left once the bare-value arm stops at its first `}`, anchored at the start.
const DEFERRED_OPENER = /^(?:\{\{|\$)/;

// Keys first: a token shape matched inside a key's body would cut the body short before the key pass reached it.
export const maskCredentialMaterial = (text: string): string =>
    ISSUED_TOKENS_G.reduce(
        (masked, token) => masked.replace(token, MASK),
        text
            .replace(new RegExp(SHARE_LINK_KEY.source, "gu"), `$1${MASK}`)
            .replace(PRIVATE_KEY_BLOCK, (_block, header: string, _label, _kind, footer: string | undefined) =>
                footer === undefined ? `${header}\n${MASK}` : `${header}\n${MASK}\n${footer}`,
            )
            .replace(PUTTY_KEY, `$1 ${MASK}`),
    )
        .replace(URL_PASSWORD, `$1${MASK}@`)
        .replace(BEARER_TOKEN_G, `$1${MASK}`)
        // Masks just the value, leaving key/separator/quoting readable; skips mirror the detector's own.
        .replace(CREDENTIAL_ASSIGNMENT_G, (match, ...groups: unknown[]) => {
            const value = (groups[0] ?? groups[1] ?? groups[2] ?? "") as string;
            const trimmed = value.trim();
            if (trimmed.length < MIN_VALUE || PLACEHOLDER.test(trimmed) || DEFERRED_OPENER.test(trimmed)) {
                return match;
            }
            // The value is the last thing matched, so its own text locates it inside the match without needing offsets.
            const at = match.lastIndexOf(value);
            return `${match.slice(0, at)}${MASK}${match.slice(at + value.length)}`;
        });
