import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityField } from "@intentic/extension-manifest";
import { parseJsonOr } from "@intentic/base/json";
import { t } from "@intentic/ui/i18n";
import { z } from "zod";

// Repairs what a person pastes or types into what the daemon's schema accepts, visibly (the box's
// value changes, or a one-line summary appears). Pure functions over (field, value); the page runs
// them on blur (quiet repairs) or paste (expansions).

// Quiet repairs: run on blur, written straight back into the box.

// Hosts that resolve to the container, not the machine the user is thinking of.
const LOCAL_HOST_RE = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0)$/i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

const isUrlField = (field: CapabilityField): boolean =>
    field.secret !== true && field.multiline !== true && field.options === undefined && field.key.toLowerCase().includes(`url`);

// Normalizes a field's value on blur: trims whitespace, strips non-digits from a port, and adds a
// scheme (http for local hosts, https otherwise) to a bare URL.
export const normalizeFieldValue = (field: CapabilityField, raw: string): string => {
    let value = raw.trim();
    if (value.length === 0) {
        return value;
    }
    if (field.key === `port`) {
        return value.replace(/\D+/gu, ``);
    }
    if (isUrlField(field) && !SCHEME_RE.test(value)) {
        const host = value.split(/[/:?#]/, 1)[0] ?? ``;
        const scheme = LOCAL_HOST_RE.test(host) || host === `host.docker.internal` ? `http` : `https`;
        value = `${scheme}://${value}`;
    }
    return value;
};

// Characters a copy carries along without showing them: zero-width spaces and joiners, a word joiner, a byte-order mark.
// Harmless in prose and fatal in a token: a request header refuses them, so the service never hears the request.
const INVISIBLE_RE = /[\u200B-\u200D\u2060\uFEFF]/gu;

// Fields where whitespace at the ends or an invisible character can never be meant: a single-line credential or address.
// Not a multi-line key (its line breaks are the content), and not a label, where a joiner is part of an emoji.
const takesCleaning = (field: CapabilityField): boolean => field.multiline !== true && (field.secret === true || isUrlField(field));

/** The value as it is sent: trimmed, and for a credential or address, nothing invisible left in it. */
export const submittedValue = (field: CapabilityField, raw: string | undefined): string =>
    (takesCleaning(field) ? (raw ?? ``).replace(INVISIBLE_RE, ``) : (raw ?? ``)).trim();

// A pasted token or URL, cleaned as it lands rather than only on the way out, so the box holds what will be sent: a
// token pasted with a trailing line break once reached a Test as "Invalid character in header content". Undefined when
// the paste needs no repair or the field is not one to clean.
export const cleanedPaste = (field: CapabilityField, pasted: string): string | undefined => {
    if (!takesCleaning(field)) {
        return undefined;
    }
    const cleaned = submittedValue(field, pasted);
    return cleaned === pasted ? undefined : cleaned;
};

// A capability's URL is dialled from inside the sandbox container, where `localhost` means the
// container itself. Returns the rewritten URL, or undefined when there's nothing to fix.
export const containerUrlFix = (field: CapabilityField, value: string | undefined): string | undefined => {
    const trimmed = (value ?? ``).trim();
    if (!isUrlField(field) || trimmed.length === 0) {
        return undefined;
    }
    const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/:?#]+)([\s\S]*)$/i.exec(trimmed);
    if (match === null || !LOCAL_HOST_RE.test(match[2] ?? ``)) {
        return undefined;
    }
    return `${match[1]}host.docker.internal${match[3]}`;
};

// The expansions: one paste answers several fields, and says what it read.

export interface PasteExpansion {
    /** field key → answer. Keys not named keep whatever they hold. */
    readonly values: Record<string, string>;
    /** The one-line account of what was read, printed under the field that took the paste. */
    readonly summary: string;
}

const hasField = (entry: CapabilityCatalogEntry, key: string): boolean => entry.fields.some((field) => field.key === key);

// Parses an SSH target as people actually paste it: `user@host`, `user@host:port`, or a full
// `ssh -p 2222 user@host` command.
const parseSshTarget = (pasted: string): PasteExpansion | undefined => {
    const tokens = pasted.trim().split(/\s+/u);
    if (tokens[0] === `ssh`) {
        tokens.shift();
    }
    let port: string | undefined;
    let target: string | undefined;
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index] ?? ``;
        if (token === `-p` || token === `-P`) {
            port = tokens[index + 1];
            index += 1;
            continue;
        }
        if (token.startsWith(`-`)) {
            continue;
        }
        target = target ?? token;
    }
    if (target === undefined) {
        return undefined;
    }
    const match = /^(?:([^@\s]+)@)?([\w.-]+)(?::(\d+))?$/u.exec(target);
    if (match === null) {
        return undefined;
    }
    const [, user, host, targetPort] = match;
    const values: Record<string, string> = { host: host ?? `` };
    const parts = [t(`capabilities.normalize.host`, { value: host ?? `` })];
    const chosenPort = port ?? targetPort;
    if (chosenPort !== undefined) {
        values[`port`] = chosenPort;
        parts.push(t(`capabilities.normalize.port`, { value: chosenPort }));
    }
    if (user !== undefined) {
        values[`user`] = user;
        parts.push(t(`capabilities.normalize.user`, { value: user }));
    }
    // A bare hostname with nothing else read from it is not an expansion, it is just a hostname.
    if (parts.length === 1) {
        return undefined;
    }
    return { values, summary: t(`capabilities.normalize.readFromPaste`, { parts: parts.join(` · `) }) };
};

// A percent sign nobody encoded ("100%sure") is part of the text, not a broken escape.
const decoded = (text: string): string => {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
};

// Parses a database connection string, filling all five boxes; the summary names what landed where,
// password included but not echoed.
const parseConnectionString = (entry: CapabilityCatalogEntry, pasted: string): PasteExpansion | undefined => {
    if (!/^(postgres(?:ql)?|mysql):\/\//i.test(pasted.trim()) || !hasField(entry, `database`) || !hasField(entry, `host`)) {
        return undefined;
    }
    let url: URL;
    try {
        url = new URL(pasted.trim());
    } catch {
        return undefined;
    }
    if (url.hostname.length === 0) {
        return undefined;
    }
    const database = decoded(url.pathname.replace(/^\//u, ``));
    const values: Record<string, string> = { host: url.hostname };
    const parts = [t(`capabilities.normalize.host`, { value: url.hostname })];
    if (url.port.length > 0) {
        values[`port`] = url.port;
        parts.push(t(`capabilities.normalize.port`, { value: url.port }));
    }
    if (database.length > 0) {
        values[`database`] = database;
        parts.push(t(`capabilities.normalize.database`, { value: database }));
    }
    if (url.username.length > 0) {
        values[`user`] = decoded(url.username);
        parts.push(t(`capabilities.normalize.user`, { value: values[`user`] }));
    }
    if (url.password.length > 0) {
        values[`password`] = decoded(url.password);
        parts.push(t(`capabilities.normalize.passwordSet`));
    }
    return { values, summary: t(`capabilities.normalize.readFromConnectionString`, { parts: parts.join(` · `) }) };
};

// Splits a repository deep link (…/tree/<ref>/<path>, …/commit/<sha>) into url, ref and path; GitHub
// and GitLab shapes. A plain repo URL passes through untouched.
const parseRepoDeepLink = (entry: CapabilityCatalogEntry, pasted: string): PasteExpansion | undefined => {
    if (!hasField(entry, `ref`)) {
        return undefined;
    }
    const match = /^(https?:\/\/[^/\s]+\/[^\s]+?)\/(?:-\/)?(tree|commit|blob)\/([^/\s]+)(?:\/([^\s]*?))?\/?$/iu.exec(pasted.trim());
    if (match === null) {
        return undefined;
    }
    const [, repo, verb, ref, path] = match;
    const values: Record<string, string> = { url: repo ?? ``, ref: ref ?? `` };
    const parts = [
        t(`capabilities.normalize.repository`, { value: repo ?? `` }),
        verb === `commit` ? t(`capabilities.normalize.commit`, { value: (ref ?? ``).slice(0, 12) }) : t(`capabilities.normalize.ref`, { value: ref ?? `` }),
    ];
    if (path !== undefined && path.length > 0 && hasField(entry, `path`)) {
        // A blob link names a file; the subdirectory the form wants is the folder it sits in.
        const directory = verb === `blob` ? path.split(`/`).slice(0, -1).join(`/`) : path;
        if (directory.length > 0) {
            values[`path`] = directory;
            parts.push(t(`capabilities.normalize.subdirectory`, { value: directory }));
        }
    }
    return { values, summary: t(`capabilities.normalize.splitLink`, { parts: parts.join(` · `) }) };
};

// IMAP hosts for common providers, looked up from the pasted address; a host already typed is left
// alone.
const IMAP_HOSTS: Readonly<Record<string, string>> = {
    "gmail.com": `imap.gmail.com`,
    "googlemail.com": `imap.gmail.com`,
    "outlook.com": `outlook.office365.com`,
    "hotmail.com": `outlook.office365.com`,
    "live.com": `outlook.office365.com`,
    "office365.com": `outlook.office365.com`,
    "yahoo.com": `imap.mail.yahoo.com`,
    "icloud.com": `imap.mail.me.com`,
    "me.com": `imap.mail.me.com`,
    "fastmail.com": `imap.fastmail.com`,
    "gmx.net": `imap.gmx.net`,
    "gmx.de": `imap.gmx.net`,
    "web.de": `imap.web.de`,
    "zoho.com": `imap.zoho.com`,
};

const parseImapAddress = (entry: CapabilityCatalogEntry, values: Readonly<Record<string, string>>, pasted: string): PasteExpansion | undefined => {
    if (!hasField(entry, `host`) || !hasField(entry, `mailbox`)) {
        return undefined;
    }
    const address = pasted.trim();
    const domain = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/u.exec(address)?.[1]?.toLowerCase();
    const host = domain === undefined ? undefined : IMAP_HOSTS[domain];
    if (host === undefined) {
        return undefined;
    }
    const expansion: Record<string, string> = { username: address };
    const current = (values[`host`] ?? ``).trim();
    if (current.length > 0 && current !== host) {
        // A host already typed stops the guess entirely; nothing is expanded here.
        return undefined;
    }
    expansion[`host`] = host;
    expansion[`port`] = `993`;
    return { values: expansion, summary: t(`capabilities.normalize.sMailServer993`, { domain, host }) };
};

// What `az ad app credential reset` prints for an app registration: the tenant, the app's (client) id and the new
// secret. The SharePoint card's guide ends its Cloud Shell command with it, so the whole answer is one paste.
const AzureAppCredential = z.object({ tenant: z.string().min(1), appId: z.string().min(1), password: z.string().min(1) });

const parseAzureAppCredential = (entry: CapabilityCatalogEntry, pasted: string): PasteExpansion | undefined => {
    if (!hasField(entry, `tenantId`) || !hasField(entry, `clientId`) || !hasField(entry, `clientSecret`)) {
        return undefined;
    }
    const credential = AzureAppCredential.safeParse(parseJsonOr(pasted.trim(), undefined)).data;
    if (credential === undefined) {
        return undefined;
    }
    const parts = [
        t(`capabilities.normalize.tenant`, { value: credential.tenant }),
        t(`capabilities.normalize.client`, { value: credential.appId }),
        t(`capabilities.normalize.secretSet`),
    ];
    return {
        values: { tenantId: credential.tenant, clientId: credential.appId, clientSecret: credential.password },
        summary: t(`capabilities.normalize.readFromAzureCli`, { parts: parts.join(` · `) }),
    };
};

// A Discord bot token is three dot-separated parts, the first the bot's user id in base64, and a bot's user id is its
// application's: the id the connected card's invite link is built from, read here so nobody has to look it up.
const DISCORD_ID_RE = /^\d{17,20}$/u;

const parseDiscordBotToken = (entry: CapabilityCatalogEntry, field: CapabilityField, pasted: string): PasteExpansion | undefined => {
    if (field.secret !== true || !hasField(entry, `applicationId`)) {
        return undefined;
    }
    const token = submittedValue(field, pasted);
    const [head, ...rest] = token.split(`.`);
    if (head === undefined || rest.length !== 2 || !/^[\w-]+$/u.test(head) || head.length % 4 === 1) {
        return undefined;
    }
    const id = atob(head.replaceAll(`-`, `+`).replaceAll(`_`, `/`).padEnd(Math.ceil(head.length / 4) * 4, `=`));
    if (!DISCORD_ID_RE.test(id)) {
        return undefined;
    }
    return { values: { [field.key]: token, applicationId: id }, summary: t(`capabilities.normalize.applicationFromToken`, { value: id }) };
};

// Routes one paste to whichever expansion recognises it; which field it landed in is part of the
// meaning (host vs username vs url).
export const expandPaste = (
    entry: CapabilityCatalogEntry,
    field: CapabilityField,
    values: Readonly<Record<string, string>>,
    pasted: string,
): PasteExpansion | undefined => {
    const azure = parseAzureAppCredential(entry, pasted);
    if (azure !== undefined) {
        return azure;
    }
    const discord = parseDiscordBotToken(entry, field, pasted);
    if (discord !== undefined) {
        return discord;
    }
    if (entry.kind === `ssh` && (field.key === `host` || field.key === `user`)) {
        return parseSshTarget(pasted);
    }
    if (field.key === `host` || field.key === `port` || field.key === `database` || field.key === `user`) {
        const connection = parseConnectionString(entry, pasted);
        if (connection !== undefined) {
            return connection;
        }
    }
    if (field.key === `username`) {
        const imap = parseImapAddress(entry, values, pasted);
        if (imap !== undefined) {
            return imap;
        }
    }
    if (field.key === `url`) {
        return parseRepoDeepLink(entry, pasted);
    }
    return undefined;
};

// The live account of an opaque paste: what a WireGuard blob actually holds.

export interface ConfSummary {
    readonly text: string;
    /** True when the blob is recognisably broken (a config that lost its [Peer]) rather than merely described. */
    readonly warning: boolean;
}

// Reads a pasted WireGuard blob the way the daemon will, catching a lost [Peer] before a failed
// connect. Countries come from the `# country: XX` convention; absent is not an error.
export const wireguardSummary = (value: string | undefined): ConfSummary | undefined => {
    const text = (value ?? ``).trim();
    if (text.length === 0) {
        return undefined;
    }
    const interfaces = (text.match(/^\s*\[interface\]/gim) ?? []).length;
    if (interfaces === 0) {
        return undefined;
    }
    const peers = (text.match(/^\s*\[peer\]/gim) ?? []).length;
    const endpoints = [...text.matchAll(/^\s*endpoint\s*=\s*(\S+)/gim)].map((match) => match[1] ?? ``);
    const countries = [...new Set([...text.matchAll(/^\s*#\s*country:\s*([a-z]{2})\b/gim)].map((match) => (match[1] ?? ``).toUpperCase()))];
    const parts = [t(`capabilities.normalize.configCount`, { count: interfaces }, interfaces)];
    if (peers < interfaces) {
        return {
            text: t(`capabilities.normalize.peersMissing`, { configs: parts[0] ?? ``, count: peers }, peers),
            warning: true,
        };
    }
    if (endpoints.length > 0) {
        parts.push(
            endpoints.length === 1
                ? t(`capabilities.normalize.endpoint`, { value: endpoints[0] ?? `` })
                : t(`capabilities.normalize.endpointCount`, { count: endpoints.length }, endpoints.length),
        );
    }
    if (countries.length > 0) {
        parts.push(countries.join(`, `));
    }
    return { text: t(`capabilities.normalize.readSummary`, { parts: parts.join(` · `) }), warning: false };
};

// Whether this field is the kind the summary above narrates: a multiline WireGuard config box.
export const summarisesWireguard = (entry: CapabilityCatalogEntry, field: CapabilityField): boolean =>
    field.key === `config` && field.multiline === true && (entry.kind === `vpn` || entry.kind === `exit`);
