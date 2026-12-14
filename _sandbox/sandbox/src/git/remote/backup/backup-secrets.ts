import type { SecretFinding } from "@intentic/sandbox-contract/schemas/git/backup";
import { opt } from "../../../opt.js";
import { isEnvFileName } from "../../changes/scratch.js";

/* THE SECRET CHECK'S EYES: what in a patch looks like a password, token or key. Pure: it reads the lines a push would
   add (backup-secret-gate.ts reads them out of git) and answers where something was found, never what. A maker who
   cannot read code reads every finding, so a false alarm costs more here than a miss: every rule is a shape that is a
   credential nearly whenever it appears, and a value that reads as a stand-in (`xxx`, `your-key-here`, `${VAR}`, a
   test's fake) is passed over.

   The rules, in the order a line is tried, the first that matches being the line's one finding:
   - a private key block, its BEGIN line followed by a key's body
   - the token formats services issue: AWS, GitHub, GitLab, Slack, Stripe live, Anthropic, OpenAI, Google, SendGrid,
     npm, Twilio
   - in a config-like file, a `password`/`secret`/`token`/`api_key`/`private_key` set to a long literal that reads as
     random
   - a new environment file (`.env`, `.env.local`, `prod.env`) holding values: one finding for the file, unless a rule
     above already found something in it
   A file under a tests or fixtures folder, or named as a test, is held to the token formats alone, and a token there
   reading as a test's own (`test`, `mock`, `fake`) is passed over. */

/** One line a commit adds, as the patch has it. */
export interface AddedLine {
    readonly text: string;
    // The line in the file as it would be sent.
    readonly line: number;
}

/** One file a commit adds or changes, with the lines it adds. */
export interface AddedFile {
    readonly path: string;
    // The commit that brings it, in full; absent for a patch read outside a commit.
    readonly commit?: string | undefined;
    // The file is new in that commit.
    readonly created: boolean;
    readonly lines: readonly AddedLine[];
}

// At most this many findings are kept: past it, a person has enough to act on, and the status stays small.
const MAX_FINDINGS = 50;
// A line is read this far: a minified bundle's line can run to megabytes, and no credential needs more to be seen.
const MAX_LINE_CHARS = 4096;

// Files no credential is looked for in: dependency lockfiles (hashes and registry URLs, rewritten wholesale), minified
// bundles and source maps (one huge line of identifiers), and test snapshots (whatever the fixtures held). The gate
// also leaves them out of what git prints (backup-secret-gate.ts), so their bytes are never read.
export const SKIPPED_NAMES: readonly string[] = [
    "package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lock",
    "bun.lockb",
    "deno.lock",
    "Cargo.lock",
    "Gemfile.lock",
    "poetry.lock",
    "Pipfile.lock",
    "uv.lock",
    "composer.lock",
    "go.sum",
    "flake.lock",
    "mix.lock",
    "pubspec.lock",
    "packages.lock.json",
    "gradle.lockfile",
];
export const SKIPPED_EXTENSIONS: readonly string[] = [".min.js", ".min.css", ".map", ".snap"];

const nameOf = (path: string): string => path.split("/").at(-1) ?? path;

const isSkippedPath = (path: string): boolean => {
    const name = nameOf(path);
    return SKIPPED_NAMES.includes(name) || SKIPPED_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension));
};

// Folders and names that hold tests and their fixtures.
const FIXTURE_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "fixture", "fixtures", "__fixtures__", "testdata", "test-data", "mocks", "__mocks__"]);
const FIXTURE_NAME = /(?:\.(?:test|spec|fixture|mock)s?\.[a-z0-9]+$|^test_[^/]*\.py$|_test\.(?:go|py)$)/i;

export const isFixturePath = (path: string): boolean => {
    const segments = path.toLowerCase().split("/");
    return segments.slice(0, -1).some((segment) => FIXTURE_DIRS.has(segment)) || FIXTURE_NAME.test(segments.at(-1) ?? "");
};

// Files whose assignments are settings rather than code: by extension, or by a name that says so (`config.ts`,
// `settings.py`, `secrets.json`).
const CONFIG_EXTENSIONS = /\.(?:json|jsonc|json5|ya?ml|toml|ini|cfg|conf|config|properties|env|tfvars|tf|hcl|npmrc|pypirc|netrc)$/i;
const CONFIG_NAME = /(?:^|[._-])(?:config|configuration|settings|secrets?|credentials?)(?:[._-]|$)/i;
const CONFIG_DOTFILES = new Set([".npmrc", ".pypirc", ".netrc", ".yarnrc", ".yarnrc.yml", "credentials"]);

const isEnvStyleName = (name: string): boolean => isEnvFileName(name) || (/\.env$/i.test(name) && name.length > 4);

const isConfigLike = (path: string): boolean => {
    const name = nameOf(path);
    return CONFIG_DOTFILES.has(name.toLowerCase()) || isEnvStyleName(name) || CONFIG_EXTENSIONS.test(name) || CONFIG_NAME.test(name);
};

// A value standing in for one: documentation's, a template's, or a reference to where the real one lives.
const PLACEHOLDER =
    /example|sample|dummy|fake|placeholder|redacted|changeme|change[_-]me|your|xxxx|\*\*\*\*|\.\.\.\.|<|>|\$\{|\{\{|%\(|process\.env|os\.environ|getenv|env\(|insert|replace|todo/i;
// What a test's own token says it is, under a tests or fixtures folder.
const FIXTURE_WORDS = /test|mock|fixture|stub|fake/i;
// Ascending runs a person types (`123456`, `abcdef`) and one character over and over (`000000`).
const ASCENDING = "0123456789abcdefghijklmnopqrstuvwxyz";
const typedRun = (value: string): boolean => {
    const lower = value.toLowerCase();
    for (let at = 0; at + 6 <= lower.length; at++) {
        const window = lower.slice(at, at + 6);
        if (ASCENDING.includes(window) || /^(.)\1{5}$/.test(window)) {
            return true;
        }
    }
    return false;
};

/** Whether a value reads as a stand-in rather than a credential; under a fixtures folder, a test's own reads so too. */
const looksFake = (value: string, fixture = false): boolean => {
    if (PLACEHOLDER.test(value) || (fixture && FIXTURE_WORDS.test(value)) || typedRun(value)) {
        return true;
    }
    return new Set(value).size < Math.max(4, value.length / 6);
};

/** Bits per character, read off the value's own characters. */
const entropyOf = (value: string): number => {
    const counts = new Map<string, number>();
    for (const char of value) {
        counts.set(char, (counts.get(char) ?? 0) + 1);
    }
    let bits = 0;
    for (const count of counts.values()) {
        const share = count / value.length;
        bits -= share * Math.log2(share);
    }
    return bits;
};

interface TokenRule {
    readonly rule: string;
    readonly pattern: RegExp;
    // The capture holding the credential itself, when the pattern also matches its name; 0 is the whole match.
    readonly group?: number;
}

// An assignment's separator, as config and code spell it.
const SET = String.raw`["']?\s*(?:=>|:=|[:=])\s*["']?`;

// The formats services issue, each specific enough that a match is a credential unless its value is a stand-in.
// Anthropic before OpenAI: both begin `sk-`.
const TOKEN_RULES: readonly TokenRule[] = [
    { rule: "AWS access key", pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/ },
    { rule: "AWS secret key", pattern: new RegExp(String.raw`aws_?secret_?access_?key${SET}([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])`, "i"), group: 1 },
    { rule: "AWS secret key", pattern: new RegExp(String.raw`\bsecret_?access_?key${SET}([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])`, "i"), group: 1 },
    { rule: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,251}\b/ },
    { rule: "GitHub token", pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
    { rule: "GitLab token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/ },
    { rule: "Slack token", pattern: /\bxox[abposr]-(?:[0-9]+-)+[A-Za-z0-9]{8,}(?![A-Za-z0-9-])/ },
    { rule: "Stripe live key", pattern: /\b[rs]k_live_[0-9A-Za-z]{20,}\b/ },
    { rule: "Anthropic key", pattern: /\bsk-ant-[a-z0-9]+-[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/ },
    { rule: "OpenAI key", pattern: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/ },
    { rule: "OpenAI key", pattern: /\bsk-[A-Za-z0-9]{32,}\b/ },
    { rule: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/ },
    { rule: "SendGrid key", pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/ },
    { rule: "npm token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
    { rule: "Twilio key", pattern: /\bSK[0-9a-f]{32}\b/ },
    { rule: "Twilio key", pattern: new RegExp(String.raw`twilio_?auth_?token${SET}([0-9a-f]{32})\b`, "i"), group: 1 },
];

// A key name ending in one of these words, set to a literal: `DB_PASSWORD=`, `"apiKey":`, `client_secret:`.
const GENERIC = /(?:password|passwd|secret|secret_?key|token|api[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*(?:=>|:=|[:=])\s*(["'`]?)([^\s"'`,;]+)\1/gi;

// A generic value is a credential only when it is long and reads as random: letters and digits both, no path or URL,
// no reference to somewhere else.
const GENERIC_MIN_LENGTH = 16;
const GENERIC_MAX_LENGTH = 256;
const GENERIC_MIN_ENTROPY = 3.2;
const isCredentialValue = (value: string): boolean =>
    value.length >= GENERIC_MIN_LENGTH &&
    value.length <= GENERIC_MAX_LENGTH &&
    /[0-9]/.test(value) &&
    /[A-Za-z]/.test(value) &&
    !/^[$!@&*/~.]/.test(value) &&
    !value.includes("://") &&
    // A path: base64 has slashes, but never beside dashes, dots or underscores.
    !(value.includes("/") && /[-._]/.test(value)) &&
    !looksFake(value) &&
    entropyOf(value) >= GENERIC_MIN_ENTROPY;

const PRIVATE_KEY_BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
// A key's body: base64 of some length, or the header an encrypted PEM opens with.
const KEY_BODY = /^\s*["']?(?:[A-Za-z0-9+/=]{40,}|Proc-Type:)/;

// A private key's BEGIN line counts only when a key's body follows it, on the next line or after an escaped newline on
// the same one (a JSON service account), so code that looks for the marker is not a finding.
const privateKeyAt = (lines: readonly AddedLine[], index: number): boolean => {
    const current = lines[index];
    const begin = current === undefined ? null : PRIVATE_KEY_BEGIN.exec(current.text);
    if (current === undefined || begin === null) {
        return false;
    }
    const after = current.text.slice(begin.index + begin[0].length);
    const escaped = after.match(/^(?:\\r)?\\n(.*)$/);
    if (escaped !== null) {
        return KEY_BODY.test(escaped[1] ?? "");
    }
    const next = lines[index + 1];
    return after.trim() === "" && next !== undefined && next.line === current.line + 1 && KEY_BODY.test(next.text);
};

const tokenRuleOf = (text: string, fixture: boolean): string | undefined => {
    for (const { rule, pattern, group = 0 } of TOKEN_RULES) {
        const found = pattern.exec(text);
        const value = found?.[group];
        if (value !== undefined && !looksFake(value, fixture)) {
            return rule;
        }
    }
    return undefined;
};

const genericFound = (text: string): boolean => {
    for (const found of text.matchAll(GENERIC)) {
        if (isCredentialValue(found[2] ?? "")) {
            return true;
        }
    }
    return false;
};

// One environment file line's value, without quotes or a trailing comment; undefined for a comment or a blank.
const ENV_LINE = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/;
const envValueOf = (text: string): string | undefined => {
    const assigned = ENV_LINE.exec(text);
    if (assigned === null) {
        return undefined;
    }
    const raw = (assigned[1] ?? "").trim();
    const quoted = /^(["'])(.*)\1/.exec(raw);
    return (quoted === null ? raw.replace(/\s+#.*$/, "") : (quoted[2] ?? "")).trim();
};

// An environment file's value that holds something: not empty, not a stand-in, and not one of the settings every
// project writes in the open (a number, a switch, a single word like `production`, a URL with no password in it).
const holdsValue = (value: string | undefined): boolean =>
    value !== undefined &&
    value !== "" &&
    !looksFake(value) &&
    !/^-?[0-9.]+$/.test(value) &&
    !/^(?:true|false|yes|no|on|off|null|none)$/i.test(value) &&
    !/^[A-Za-z]{1,12}$/.test(value) &&
    !/^https?:\/\/[^@\s]*$/i.test(value);

const findingOf = (file: AddedFile, line: number, rule: string): SecretFinding => ({ path: file.path, line, rule, ...opt("commit", file.commit?.slice(0, 7)) });

/** What one added file holds that looks like a credential, a finding per line at most. */
const fileFindings = (file: AddedFile): SecretFinding[] => {
    if (isSkippedPath(file.path)) {
        return [];
    }
    const fixture = isFixturePath(file.path);
    const config = !fixture && isConfigLike(file.path);
    const found: SecretFinding[] = [];
    file.lines.forEach((added, index) => {
        const text = added.text.length > MAX_LINE_CHARS ? added.text.slice(0, MAX_LINE_CHARS) : added.text;
        const rule = !fixture && privateKeyAt(file.lines, index) ? "private key" : (tokenRuleOf(text, fixture) ?? (config && genericFound(text) ? "password or secret" : undefined));
        if (rule !== undefined) {
            found.push(findingOf(file, added.line, rule));
        }
    });
    if (found.length === 0 && file.created && !fixture && isEnvStyleName(nameOf(file.path))) {
        const valued = file.lines.find((added) => holdsValue(envValueOf(added.text)));
        if (valued !== undefined) {
            found.push(findingOf(file, valued.line, ".env file"));
        }
    }
    return found;
};

/** Every place the added files look like they hold a credential, up to MAX_FINDINGS, by path and line. */
export const findSecrets = (files: readonly AddedFile[]): SecretFinding[] => {
    const found: SecretFinding[] = [];
    for (const file of files) {
        for (const finding of fileFindings(file)) {
            if (found.length >= MAX_FINDINGS) {
                break;
            }
            found.push(finding);
        }
    }
    return found.toSorted((a, b) => (a.path === b.path ? (a.line ?? 0) - (b.line ?? 0) : a.path < b.path ? -1 : 1));
};

// The mark the gate's `git log --format` opens each commit with, before the commit's full sha.
export const COMMIT_MARK = "\u0001";

// A path as git's diff header writes it: `b/` prefixed, C-quoted when it holds a quote, a backslash or a control
// character, and followed by a tab when it holds a space.
const ESCAPES = new Map([
    ["a", 7],
    ["b", 8],
    ["f", 12],
    ["n", 10],
    ["r", 13],
    ["t", 9],
    ["v", 11],
    ['"', 34],
    ["\\", 92],
]);
const unquoted = (quoted: string): string => {
    const bytes: number[] = [];
    for (let at = 1; at < quoted.length - 1; at++) {
        const char = quoted[at] ?? "";
        if (char !== "\\") {
            bytes.push(...Buffer.from(char));
            continue;
        }
        const next = quoted[at + 1] ?? "";
        if (/[0-7]/.test(next)) {
            bytes.push(Number.parseInt(quoted.slice(at + 1, at + 4), 8));
            at += 3;
        } else {
            bytes.push(ESCAPES.get(next) ?? next.charCodeAt(0));
            at += 1;
        }
    }
    return Buffer.from(bytes).toString("utf8");
};
const pathOfHeader = (header: string): string | undefined => {
    const named = header.replace(/\t$/, "");
    const path = named.startsWith('"') && named.endsWith('"') ? unquoted(named) : named;
    return path.startsWith("b/") ? path.slice(2) : undefined;
};

interface OpenFile {
    path?: string | undefined;
    created: boolean;
    binary: boolean;
    lines: AddedLine[];
}

/**
 * The files and added lines of `git log -p` output, each commit opened by COMMIT_MARK and its sha (or a bare `git diff`,
 * with no commit). Read with `-U0`, `a/` and `b/` prefixes; a binary file adds no lines, and a deletion is no file.
 */
export const parsePatch = (patch: string): AddedFile[] => {
    const files: AddedFile[] = [];
    let commit: string | undefined;
    let file: OpenFile | undefined;
    let hunk = false;
    let next = 0;
    const close = (): void => {
        if (file?.path !== undefined && !file.binary && file.lines.length > 0) {
            files.push({ path: file.path, commit, created: file.created, lines: file.lines });
        }
        file = undefined;
        hunk = false;
    };
    for (const line of patch.split("\n")) {
        if (line.startsWith(COMMIT_MARK)) {
            close();
            commit = line.slice(COMMIT_MARK.length).trim() || undefined;
        } else if (line.startsWith("diff --git ")) {
            close();
            file = { created: false, binary: false, lines: [] };
        } else if (file === undefined) {
            continue;
        } else if (hunk && line.startsWith("+")) {
            file.lines.push({ text: line.slice(1), line: next });
            next += 1;
        } else if (hunk && line.startsWith(" ")) {
            next += 1;
        } else if (hunk && (line.startsWith("-") || line.startsWith("\\"))) {
            continue;
        } else if (line.startsWith("@@ ")) {
            const start = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
            next = start === null ? 1 : Number(start[1]);
            hunk = true;
        } else if (line.startsWith("new file mode")) {
            file.created = true;
        } else if (line.startsWith("+++ ")) {
            file.path = pathOfHeader(line.slice(4));
        } else if (line.startsWith("Binary files ")) {
            file.binary = true;
        }
    }
    close();
    return files;
};

/** The findings of a patch as text. */
export const scanPatch = (patch: string): SecretFinding[] => findSecrets(parsePatch(patch));
