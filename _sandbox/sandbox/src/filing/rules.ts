import type { DownloadOrigin } from "@intentic/sandbox-contract/schemas/sends";
import { DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";
import { extOf, isProgram } from "./file-kinds.js";
import type { StoredFiling, StoredRule } from "./filing-store.js";

// WHAT IS LEARNED FROM A FILE SOMEBODY MOVED: the next of its kind from the same site goes where it went. A site and an
// extension, because that is what repeats (a phone bill, a payslip, a bank's statement) and it can be said in one line and
// taken back. A site that serves everybody's files to everybody says nothing about any of them.

const SHARED: readonly string[] = [
    // mail, chats and drives
    "google.com", "googleusercontent.com", "gmail.com", "outlook.com", "live.com", "office.com", "office365.com", "sharepoint.com", "onedrive.com", "icloud.com",
    "icloud-content.com", "yahoo.com", "proton.me", "dropbox.com", "dropboxusercontent.com", "box.com", "whatsapp.com", "whatsapp.net", "telegram.org", "t.me",
    "slack.com", "discord.com", "discordapp.com", "messenger.com", "facebook.com", "fbcdn.net", "teams.microsoft.com", "notion.so", "notion.site", "notion-static.com",
    // passing files on
    "wetransfer.com", "we.tl", "file.io", "transfer.sh", "mega.nz", "mediafire.com", "smash.gg", "swisstransfer.com",
    // where anybody publishes
    "github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org", "sourceforge.net", "huggingface.co", "hf.co", "archive.org", "reddit.com", "redd.it", "x.com",
    "twimg.com", "pinterest.com", "pinimg.com", "chatgpt.com", "oaiusercontent.com", "claude.ai",
    // storage and delivery behind any site
    "amazonaws.com", "cloudfront.net", "windows.net", "azureedge.net", "googleapis.com", "r2.dev", "r2.cloudflarestorage.com", "backblazeb2.com", "digitaloceanspaces.com",
    "akamaized.net", "fastly.net", "b-cdn.net", "localhost",
];
const isShared = (host: string): boolean => SHARED.some((shared) => host === shared || host.endsWith(`.${shared}`)) || /^[\d.:[\]]+$/u.test(host);

export interface RuleKey {
    readonly host: string;
    readonly ext: string;
}

/** What a file would be remembered by; undefined for one that came off no site, off one that says nothing, or that is a program. */
export const ruleKeyOf = (from: DownloadOrigin | undefined, name: string): RuleKey | undefined => {
    if (from?.kind !== "web" || from.host === undefined || isProgram(name)) {
        return undefined;
    }
    const host = from.host.toLowerCase().replace(/:\d+$/u, "").replace(/^www\./u, "");
    return host === "" || isShared(host) ? undefined : { host, ext: extOf(name) };
};

const isFor =
    (key: RuleKey) =>
    (rule: RuleKey): boolean =>
        rule.host === key.host && rule.ext === key.ext;
const mixedKey = ({ host, ext }: RuleKey): string => `${host} ${ext}`;

export const ruleFor = (rules: readonly StoredRule[], key: RuleKey | undefined): StoredRule | undefined => (key === undefined ? undefined : rules.find(isFor(key)));

const RULES_KEPT = 200;

export interface MovedFile {
    readonly key: RuleKey;
    /** When it arrived, which is what tells one file from the next. */
    readonly at: number;
    readonly to: string;
    /** The sandbox had put it where it was, and nobody had moved it since. */
    readonly filed: boolean;
}

/** The settings after somebody moved a file, with the rule it left behind where it left one. Pure. */
export const learned = (held: StoredFiling, moved: MovedFile, id: () => string): { readonly held: StoredFiling; readonly rule?: StoredRule } => {
    const known = ruleFor(held.rules, moved.key);
    const without = held.rules.filter((rule) => rule !== known);
    const isBack = moved.to === DOWNLOADS_FOLDER;
    if (known !== undefined && known.folder !== moved.to && known.of !== moved.at) {
        // Two files of one kind in two places: the site says nothing of where they go.
        return { held: { ...held, rules: without, mixed: [...new Set([...held.mixed, mixedKey(moved.key)])] } };
    }
    if (isBack && !moved.filed) {
        // Somebody takes their own move back, and what it taught with it.
        return { held: { ...held, rules: without } };
    }
    if (held.mixed.includes(mixedKey(moved.key))) {
        return { held };
    }
    const rule: StoredRule = { ...(known ?? { id: id(), ...moved.key }), folder: moved.to, of: moved.at };
    return { held: { ...held, rules: [rule, ...without].slice(0, RULES_KEPT) }, rule };
};

const renamed = (path: string, from: string, to: string): string => (path === from || path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path);

/** The settings after a folder was moved or renamed: its line, and what goes to it, follow. Pure; the same value where nothing named it. */
export const folderRenamed = (held: StoredFiling, from: string, to: string): StoredFiling => {
    const touches = [...Object.keys(held.folders), ...held.rules.map(({ folder }) => folder)].some((path) => renamed(path, from, to) !== path);
    return touches
        ? {
              ...held,
              folders: Object.fromEntries(Object.entries(held.folders).map(([path, said]) => [renamed(path, from, to), said])),
              rules: held.rules.map((rule) => ({ ...rule, folder: renamed(rule.folder, from, to) })),
          }
        : held;
};
