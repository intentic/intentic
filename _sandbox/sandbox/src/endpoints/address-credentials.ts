import { holdsCredentialToken } from "@intentic/sandbox-contract/policy/credential-material";
import { parseHeaders } from "./endpoint-config.js";

// The credentials typed into a field that is not a credential's: a sign-in inside a server's address, a key in its query,
// an auth header among a model endpoint's extra ones. One reading of which part is one, for what may be shown, committed
// or published without it (capabilities/credentials/secret-fields.ts, definition/definition-tokens.ts) and for a message
// that names a server.

const WEB = /^\s*(?:https?|wss?):/i;
const ADDRESS = /^\s*(?:(?:https?|wss?):|[a-z][a-z\d+.-]*:\/\/)/i;

const KEY_NAME = /key(?!word)|token|secret|passw|passphrase|pwd|auth|credential|signature|session|jwt|^(?:code|pass|pat|sig)$/i;
// An unbroken run with letters and digits both, as keys are and names, dates and versions are not.
const KEY_VALUE = /(?=\w*\d)(?=\w*[a-z])\w{16,}/i;

// The pairs of a query or a fragment ("?a=1&b=2"), each as written.
const pairsOf = (part: string): string[] => (part === "" ? [] : part.slice(1).split("&"));
const splitPair = (pair: string): readonly [string, string] => {
    const [name = "", value = ""] = pair.split(/=(.*)/s);
    return [name, value];
};
// Read as a key, by name or by value.
const holdsKey = (pair: string): boolean => {
    const [name, value] = splitPair(pair);
    return value === "" ? KEY_VALUE.test(name) : KEY_NAME.test(name) || KEY_VALUE.test(value) || holdsCredentialToken(value);
};
const joined = (lead: string, pairs: readonly string[]): string => (pairs.length === 0 ? "" : `${lead}${pairs.join("&")}`);
const withoutKeys = (part: string): string => {
    const kept = pairsOf(part)
        .filter((pair) => !holdsKey(pair))
        .join("&");
    return kept === "" ? "" : `${part.slice(0, 1)}${kept}`;
};

/**
 * An address without its password and keys, byte for byte as given when it holds none. A user name goes with them on the
 * web, where a token is often the user, and stays elsewhere: git@ is how an ssh remote is reached.
 */
export const publicAddress = (address: string): string => {
    if (!ADDRESS.test(address)) {
        return address;
    }
    const url = URL.parse(address);
    if (url === null) {
        // Git keeps a remote no parser reads; whatever stands before its host goes all the same.
        return WEB.test(address) ? address.replace(/\/\/.*@/s, "//") : address;
    }
    const [search, hash] = [withoutKeys(url.search), withoutKeys(url.hash)];
    const username = WEB.test(address) ? "" : url.username;
    if (url.username === username && url.password === "" && url.search === search && url.hash === hash) {
        return address;
    }
    return Object.assign(url, { username, password: "", search, hash }).href;
};

/**
 * The address somebody was shown without its credential, with the credential `held` has: they may have changed the rest of
 * it since. One that brings its own replaces it, and another server is never sent it.
 */
export const withCredentialOf = (held: string, shown: string): string => {
    if (publicAddress(held) === shown) {
        return held;
    }
    const [from, to] = [URL.parse(held), URL.parse(shown)];
    if (
        publicAddress(shown) !== shown ||
        from === null ||
        to === null ||
        from.host !== to.host ||
        (from.protocol !== to.protocol && to.protocol !== "https:")
    ) {
        return shown;
    }
    // A pair of the same name written since stands in place of the key.
    const withKeys = (lead: string, theirs: string, ours: string): string => {
        const named = new Set(pairsOf(ours).map((pair) => splitPair(pair)[0]));
        return joined(lead, [...pairsOf(ours), ...pairsOf(theirs).filter((pair) => holdsKey(pair) && !named.has(splitPair(pair)[0]))]);
    };
    const [search, hash] = [withKeys("?", from.search, to.search), withKeys("#", from.hash, to.hash)];
    if (from.username === "" && from.password === "" && search === to.search && hash === to.hash) {
        return shown;
    }
    return Object.assign(to, { username: from.username, password: from.password, search, hash }).href;
};

/** Credentials by the place each stands in, a name a `{{secret:…}}` reference can carry. */
export type PlacedCredentials = Readonly<Record<string, string>>;

type Found = readonly (readonly [place: string, value: string])[];

const byPlace = (found: Found): PlacedCredentials => {
    const placed: Record<string, string> = {};
    for (const [place, value] of found) {
        let name = place;
        for (let next = 2; Object.hasOwn(placed, name); next += 1) {
            name = `${place}-${String(next)}`;
        }
        placed[name] = value;
    }
    return placed;
};

const decoded = (text: string): string => {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
};

const readsAsKey = (text: string): boolean => KEY_VALUE.test(text) || holdsCredentialToken(text);

/** What `publicAddress` leaves out of an address, each value under where it stands: `password`, or its query's own name for it. */
export const addressCredentials = (address: string): PlacedCredentials => {
    const url = publicAddress(address) === address ? null : URL.parse(address);
    if (url === null) {
        return {};
    }
    // Beside a password the user is a credential only where it reads as one; alone it is what signs in.
    const signIn: Found = [
        ["user", url.password === "" || readsAsKey(url.username) ? url.username : ""],
        ["password", url.password],
    ];
    const keys: Found = [...pairsOf(url.search), ...pairsOf(url.hash)].filter(holdsKey).map((pair) => {
        const [name, value] = splitPair(pair);
        return value === "" ? ["key", name] : [/^[\w.-]+$/.test(name) && !readsAsKey(name) ? name : "key", value];
    });
    return byPlace([...signIn.filter(([, value]) => value !== ""), ...keys].map(([place, value]) => [place, decoded(value)]));
};

// Allowed by name, not denied by pattern: a gateway names its own auth header, and no list of those is ever complete.
const PUBLIC_HEADERS: ReadonlySet<string> = new Set([
    "accept",
    "accept-language",
    "anthropic-beta",
    "anthropic-version",
    "content-type",
    "http-referer",
    "openai-beta",
    "openai-organization",
    "openai-project",
    "user-agent",
    "x-title",
]);

const headerOf = (line: string): readonly [string, string] | undefined => Object.entries(parseHeaders(line))[0];

// Lines that are no header (a comment, a loose paste) are never sent, and can hold a key as well as one that is.
const isPublicLine = (line: string): boolean => {
    const header = headerOf(line);
    return (
        line.trim() === "" ||
        (header !== undefined &&
            PUBLIC_HEADERS.has(header[0].toLowerCase()) &&
            publicAddress(header[1]) === header[1] &&
            !holdsCredentialToken(header[1]))
    );
};

// Named only where the name is plainly one: what stands before a colon can be the key itself.
const isPlainName = (name: string): boolean => /^[a-z]+(?:-[a-z]+)*$/i.test(name);

/** The lines of a block of extra headers that say nothing secret; empty when none does. */
export const publicHeaders = (headers: string): string => {
    const kept = headers.split("\n").filter(isPublicLine).join("\n");
    return kept.trim() === "" ? "" : kept;
};

/** The names of the headers in a block, in order, each said once. */
export const headerNames = (headers: string): string[] => Object.keys(parseHeaders(headers)).filter(isPlainName);

/** The header lines `publicHeaders` leaves out, in words that name each header and never a value; undefined when it leaves none out. */
export const heldHeaders = (headers: string): string | undefined => {
    const dropped = headers.split("\n").filter((line) => !isPublicLine(line));
    if (dropped.length === 0) {
        return undefined;
    }
    const names = headerNames(dropped.join("\n"));
    return names.length === 0 ? "lines of its extra headers" : `its extra headers ${names.join(", ")}`;
};

// An auth header's scheme is no part of the key after it, which is printed alone as often.
const SCHEME = /^(?:basic|bearer|token)\s+(?=\S)/i;

const lineCredentials = (line: string, number: number): Found => {
    // One commented out is a header all the same to whoever reads it.
    const text = line.replace(/^[\s#]+/, "").trim();
    const [name, value] = headerOf(text) ?? [undefined, text];
    const key = value.replace(SCHEME, "");
    if (name !== undefined && isPlainName(name)) {
        return [[name, isPublicLine(text) ? "" : key]];
    }
    const place = `line-${String(number)}`;
    return [[place, key], ...(name !== undefined && readsAsKey(name) ? ([[place, name]] as const) : [])];
};

/** Each header's value under its name, or its line's number where the name may be a key too; empty for one that says nothing secret. */
export const headerCredentials = (headers: string): PlacedCredentials =>
    byPlace(headers.split("\n").flatMap((line, at) => (line.trim() === "" ? [] : lineCredentials(line, at + 1))));
