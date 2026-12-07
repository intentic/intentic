import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sleep } from "@intentic/base/async";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";

// Narrow mailbox key: the newest code or link a site sent; read over the curl imaps:// the IMAP skill teaches.
// Bound code lookup to a half-hour day-granular search window. A call holds until a mail from the site arrives after
// it, so a model asking right after "send me a code" is answered when the code lands, not told to try again
// (2026-10-20); the newest mail from before the call is the answer only when nothing newer comes, said as such, since
// it can be an earlier attempt's code.

const run = promisify(execFile);

export interface Mailbox {
    readonly host: string;
    readonly port: string;
    readonly username: string;
    readonly password: string;
    readonly mailbox: string;
}

// Linked entry as a mailbox, when it's a cli capability shaped like the IMAP connector's config; undefined otherwise
// (caller says "no readable mailbox").
export const mailboxOf = (capability: Capability | undefined): Mailbox | undefined => {
    if (capability?.kind !== "cli") {
        return undefined;
    }
    const config = capability.config as Record<string, string | undefined>;
    const host = config["host"];
    const username = config["username"];
    const password = config["password"];
    if (host === undefined || host === "" || username === undefined || username === "" || password === undefined || password === "") {
        return undefined;
    }
    return { host, port: config["port"] ?? "993", username, password, mailbox: config["mailbox"] ?? "INBOX" };
};

// Site's registrable label, lowercased: "reddit" from "www.reddit.com" or "x.com"; the slug itself when that's all
// there is.
export const siteToken = (site: string): string => {
    const host =
        site
            .toLowerCase()
            .replace(/^https?:\/\//, "")
            .split("/")[0] ?? "";
    const labels = host.split(".").filter((label) => label !== "");
    return (labels.length >= 2 ? labels.at(-2) : labels[0]) ?? site.toLowerCase();
};

// One fetched mail, reduced to what the tool may say.
export interface MailMatch {
    readonly from: string;
    readonly subject: string;
    readonly date: Date | undefined;
    readonly codes: readonly string[];
    readonly links: readonly string[];
}

// `* SEARCH 101 103 108` to the UIDs, oldest-first as the server lists them.
export const parseSearch = (output: string): number[] =>
    output
        .split("\n")
        .filter((line) => line.trimStart().startsWith("* SEARCH"))
        .flatMap((line) => line.match(/\d+/g) ?? [])
        .map(Number)
        .filter((uid) => Number.isFinite(uid) && uid > 0);

// Undoes quoted-printable loosely: soft breaks first (they split tokens mid-word), then =XX escapes; a bare "=" before
// non-hex is left alone.
export const decodeQuotedPrintable = (text: string): string =>
    text.replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

const headerValue = (headers: string, name: string): string => {
    // Unfolds RFC 5322 continuation lines first, then finds the field.
    const unfolded = headers.replace(/\r?\n[ \t]+/g, " ");
    const match = unfolded.match(new RegExp(`^${name}:\\s*(.*)$`, "im"));
    return match?.[1]?.trim() ?? "";
};

// Codes rank subject digits first, then body digits near a code-word, then bare body digits; deduped, ordered.
const CODE_WORDS = /\b(code|verification|verify|confirm|one[- ]?time|otp|pin|passcode)\b/i;
// A run glued to more digits (-/:.) is a date, price or version; a sentence-ending full stop doesn't disqualify.
const digitRuns = (text: string): string[] => text.match(/(?<![\d/.:-])\d{4,8}(?![\d/:-])(?!\.\d)/g) ?? [];
export const extractCodes = (subject: string, body: string): string[] => {
    const near = (text: string): string[] =>
        digitRuns(text).filter((code) => {
            const at = text.indexOf(code);
            return CODE_WORDS.test(text.slice(Math.max(0, at - 120), at + code.length + 120));
        });
    return [...new Set([...digitRuns(subject), ...near(body), ...digitRuns(body)])];
};

// Confirmation-shaped words or the site's name in the host; tracking noise (unsubscribe, preferences) dropped.
const LINK_WORDS = /verif|confirm|activat|magic|onboard|welcome|signup|sign-up|register|auth|token|invite/i;
const LINK_NOISE = /unsubscribe|preferences|privacy|terms|support|help\./i;
export const extractLinks = (body: string, token: string): string[] => {
    const urls = body.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [];
    const cleaned = urls.map((url) => url.replace(/[.,;>)]+$/, "")).filter((url) => !LINK_NOISE.test(url));
    const confirming = cleaned.filter((url) => LINK_WORDS.test(url) || url.toLowerCase().includes(token));
    return [...new Set(confirming)];
};

// "From this site" means the name appears in From or Subject only; a body mention is how a digest imroletes real
// mail.
export const matchesSite = (from: string, subject: string, token: string): boolean =>
    from.toLowerCase().includes(token) || subject.toLowerCase().includes(token);

// RFC 3501 SINCE is day-granular; starts the search a day early and lets Date headers narrow it.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const imapSince = (now: Date): string => {
    const start = new Date(now.getTime() - 24 * 3_600_000);
    return `${start.getUTCDate()}-${MONTHS[start.getUTCMonth()]}-${start.getUTCFullYear()}`;
};

const WINDOW_MS = 30 * 60_000;
// How many newest mails to read; a dozen bounds the worst case since the wanted mail arrives within seconds.
const FETCH_LIMIT = 12;
const CURL_TIMEOUT_MS = 20_000;
// How much of a body to read: enough for verification text, bounded against a newsletter's megabyte of markup.
const BODY_BYTES = 16_384;

const curl = async (mailbox: Mailbox, path: string, command?: string): Promise<string> => {
    const args = [
        "-s",
        "--max-time",
        String(CURL_TIMEOUT_MS / 1000),
        "--user",
        `${mailbox.username}:${mailbox.password}`,
        "--url",
        `imaps://${mailbox.host}:${mailbox.port}/${path}`,
        ...(command === undefined ? [] : ["-X", command]),
    ];
    const { stdout } = await run("curl", args, { timeout: CURL_TIMEOUT_MS + 5_000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
};

// One IMAP read over curl: a mailbox path, and a command when it is not a plain fetch. A seam, so the waiting can be
// tested without a server.
export type ImapRead = (path: string, command?: string) => Promise<string>;

const curlRead =
    (mailbox: Mailbox): ImapRead =>
    (path, command) =>
        curl(mailbox, path, command);

// The newest of `uids` from the site, read newest first; past the window (when one is given) means none is. Throws on
// transport failure (bad credentials, unreachable host), surfaced as the tool's error text.
const newestFromSite = async (read: ImapRead, mailbox: Mailbox, uids: readonly number[], token: string, windowFrom: number | undefined): Promise<MailMatch | undefined> => {
    for (const uid of uids.toSorted((a, b) => b - a).slice(0, FETCH_LIMIT)) {
        const headers = await read(`${mailbox.mailbox};UID=${uid};SECTION=HEADER`);
        const from = headerValue(headers, "From");
        const subject = headerValue(headers, "Subject");
        if (!matchesSite(from, subject, token)) {
            continue;
        }
        const dateHeader = headerValue(headers, "Date");
        const parsed = dateHeader === "" ? undefined : new Date(dateHeader);
        const date = parsed !== undefined && Number.isNaN(parsed.getTime()) ? undefined : parsed;
        if (windowFrom !== undefined && date !== undefined && date.getTime() < windowFrom) {
            // UIDs are allocation-ordered: the first match outside the window means every older one is too.
            return undefined;
        }
        const body = decodeQuotedPrintable(await read(`${mailbox.mailbox};UID=${uid};SECTION=TEXT;PARTIAL=0-${BODY_BYTES}`));
        return { from, subject, date, codes: extractCodes(subject, body), links: extractLinks(body, token) };
    }
    return undefined;
};

// A mail the site sent this long before the call still counts as the one asked for: the model clicks "send code",
// looks at the page, then calls, and the mail can land in between.
const JUST_BEFORE_MS = 45_000;
// How often a waiting call searches again. No IMAP IDLE: curl cannot hold one, and the IMAP extension's client lives
// in the editor's extension, not the daemon; a search for UIDs past the last seen is one small round trip.
const POLL_MS = 3_000;

export interface CodeAsk {
    readonly now: Date;
    // How long to hold for a mail arriving after the call; 0 answers from what is there.
    readonly waitMs: number;
    readonly signal?: AbortSignal | undefined;
    readonly pollMs?: number;
    readonly read?: ImapRead;
}

// `after-call`: arrived while the call waited. `just-before`: dated within JUST_BEFORE_MS before the call. `earlier`:
// the newest from before that, answered only when nothing newer came, and possibly an earlier attempt's.
export interface FoundCode extends MailMatch {
    readonly arrived: "after-call" | "just-before" | "earlier";
}

/**
 * The code or link a site sent: a mail from it arriving after the call (waited for up to `waitMs`, abortable), one
 * dated just before the call, or failing both the newest in the half-hour window, said as older; undefined for none.
 */
export const fetchEmailCode = async (mailbox: Mailbox, site: string, ask: CodeAsk): Promise<FoundCode | undefined> => {
    const read = ask.read ?? curlRead(mailbox);
    const now = ask.now.getTime();
    const token = siteToken(site);
    const uids = parseSearch(await read(mailbox.mailbox, `UID SEARCH SINCE ${imapSince(ask.now)}`));
    const before = await newestFromSite(read, mailbox, uids, token, now - WINDOW_MS);
    if (before?.date !== undefined && now - before.date.getTime() <= JUST_BEFORE_MS) {
        return { ...before, arrived: "just-before" };
    }
    // Anything with a higher UID than this arrived after the call.
    let seen = Math.max(0, ...uids);
    const deadline = now + ask.waitMs;
    // Read fresh each time: the turn can stop while a search or a sleep is under way.
    const stopped = (): boolean => ask.signal?.aborted === true;
    // allow(product-polling): the mailbox is read over curl's IMAP, one command per call, which cannot hold IDLE open for the server's word; bounded by the call's waitMs and ended by its abort.
    while (Date.now() < deadline && !stopped()) {
        await sleep(Math.min(ask.pollMs ?? POLL_MS, deadline - Date.now()), { signal: ask.signal, unref: true });
        if (stopped()) {
            break;
        }
        // `n:*` always names the newest message even when it is below n, so the UIDs are filtered here too.
        const fresh = parseSearch(await read(mailbox.mailbox, `UID SEARCH UID ${seen + 1}:*`)).filter((uid) => uid > seen);
        if (fresh.length === 0) {
            continue;
        }
        seen = Math.max(seen, ...fresh);
        const arrived = await newestFromSite(read, mailbox, fresh, token, undefined);
        if (arrived !== undefined) {
            return { ...arrived, arrived: "after-call" };
        }
    }
    return before === undefined ? undefined : { ...before, arrived: "earlier" };
};
