import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { defaultGit } from "@intentic/base/git";
import { holdsCredentialToken } from "@intentic/sandbox-contract/policy/credential-material";
import type { BundleManifest } from "@intentic/sandbox-contract/state/definition";
import { publicAddress } from "../endpoints/address-credentials.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";

// A git dir as a bundle without secrets carries it. Git keeps a sign-in wherever it writes an address down: its config
// (the repository's, a worktree's, a submodule's), the reflog of a `git pull <address>`, FETCH_HEAD and MERGE_MSG beside
// them, the older `branches/` and `remotes/`. Each is packed without it, the repository's own file untouched.
// What holds the owner's own text is left as it is: objects/, whose bytes are what a commit is named by, hooks/, and the
// file contents and patches in rr-cache/ and a stopped rebase. A token there is one they wrote, as in any file of theirs.

// An address up to the white space that ends it, read a byte to a character so that text in no known encoding survives.
const ADDRESSES = /[a-z][a-z\d+.-]*:\/\/[^\t\n\v\f\r ]+/gi;

// A base git puts in place of a prefix is joined to what follows letter by letter, so no slash is gained.
const bareAddress = (address: string): string => {
    const bare = publicAddress(address);
    return bare !== address && !address.endsWith("/") ? bare.replace(/\/$/, "") : bare;
};

const hostOf = (address: string): string | undefined => URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `http://${address}`)?.host || undefined;

// Settings that are a credential by their name, whichever tool reads them (`github.token`, `sendemail.smtpPass`).
const SECRET_NAME = /^extraheader$|(?:token|password|passphrase|pass|secret)$/i;

const quoted = (text: string): string => `"${text.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n")}"`;

interface BareConfig {
    readonly text: string;
    // The hosts a credential was for, or undefined when the config held none.
    readonly signIns: readonly string[] | undefined;
}

// A git config as git reads it, written again without its credentials, and without its comments, which can hold one too.
const bareConfig = async (path: string): Promise<BareConfig> => {
    // Read by git, so its quoting, continued lines and older section names are git's to know. Not the includes it names.
    const { stdout } = await defaultGit(tmpdir(), ["config", "--file", path, "--no-includes", "--list", "-z"]);
    const lines: string[] = [];
    const remotes = new Set<string>();
    const hosts = new Set<string>();
    let lost = false;
    const without = (given: string, bare: string): string => {
        if (bare !== given) {
            lost = true;
            const host = hostOf(bare);
            if (host !== undefined) {
                hosts.add(host);
            }
        }
        return bare;
    };
    let under = "";
    for (const entry of stdout.split("\0")) {
        const [key = "", ...rest] = entry.split("\n");
        // A key alone (`bare`) is true, which is not what an empty value says.
        const value = rest.length === 0 ? undefined : rest.join("\n");
        const [first, last] = [key.indexOf("."), key.lastIndexOf(".")];
        if (first === -1) {
            continue;
        }
        const [section, name] = [key.slice(0, first), key.slice(last + 1)];
        const about = first === last ? undefined : key.slice(first + 1, last);
        const subsection = about === undefined ? undefined : without(about, bareAddress(about));
        if (section === "credential" || SECRET_NAME.test(name) || (value !== undefined && !value.includes("://") && holdsCredentialToken(value))) {
            lost = true;
            const host = subsection?.includes("://") === true ? hostOf(subsection) : undefined;
            if (host !== undefined) {
                hosts.add(host);
            }
            continue;
        }
        const header = `[${section}${subsection === undefined ? "" : ` ${quoted(subsection)}`}]`;
        if (header !== under) {
            lines.push(header);
            under = header;
        }
        if (value === undefined) {
            lines.push(`\t${name}`);
            continue;
        }
        // A proxy may be named with no scheme, and its user is a sign-in whatever the scheme.
        const whole = name === "proxy" ? without(value, value.replace(/^([a-z][a-z\d+.-]*:\/\/)?.*@/is, "$1")) : without(value, bareAddress(value));
        const bare = whole.replace(ADDRESSES, (address) => without(address, bareAddress(address)));
        const host = section === "remote" && bare.includes("://") ? hostOf(bare) : undefined;
        if (host !== undefined) {
            remotes.add(host);
        }
        lines.push(`\t${name} = ${quoted(bare)}`);
    }
    // A header sent everywhere, or a helper for every host, was for the remotes.
    return { text: lines.map((line) => `${line}\n`).join(""), signIns: lost ? [...(hosts.size === 0 ? remotes : hosts)].toSorted() : undefined };
};

// The folders of a git dir that quote addresses, `logs/` before all; under refs/ the same names are only branches.
const QUOTING = /^(?!refs\/)(?:.*\/)?(?:logs|branches|remotes|objects\/info)\//;

// Whether a file lies at the top of a git dir: the repository's, one of its worktrees' or a submodule's. A submodule's
// name can hold slashes and a branch can be called `config`, so there it is told by what lies beside the file.
const atTop = async (inside: string, absPath: string): Promise<boolean> => {
    if (!inside.includes("/") || /^worktrees\/[^/]+\/[^/]+$/.test(inside)) {
        return true;
    }
    const dir = dirname(absPath);
    return (
        inside.startsWith("modules/") &&
        !/\/objects\//.test(inside) &&
        (await pathExists(join(dir, "HEAD"))) &&
        ((await pathExists(join(dir, "objects"))) || (await pathExists(join(dir, "commondir"))))
    );
};

// As much as git itself reads to call a file binary, such as its index.
const SNIFFED = 8000;
// No text git writes comes near it, and one that did could not be read whole.
const TEXT_LIMIT = 256 * 1024 * 1024;

const bareText = async (path: string): Promise<Buffer | "left-out" | undefined> => {
    const handle = await open(path, "r").catch(undefinedIfMissing);
    if (handle === undefined) {
        return undefined;
    }
    try {
        const { size } = await handle.stat();
        const start = await handle.read(Buffer.alloc(SNIFFED), 0, SNIFFED, 0);
        if (start.buffer.subarray(0, start.bytesRead).includes(0)) {
            return undefined;
        }
        if (size > TEXT_LIMIT) {
            return "left-out";
        }
        const text = (await handle.readFile()).toString("latin1");
        const bare = text.replace(ADDRESSES, (match) => {
            const address = Buffer.from(match, "latin1").toString("utf8");
            const without = bareAddress(address);
            return without === address ? match : Buffer.from(without, "utf8").toString("latin1");
        });
        return Buffer.from(bare, "latin1");
    } finally {
        await handle.close();
    }
};

// How git exits over a config it cannot parse, or one gone since it was listed; any other failure is not the config's.
const UNREADABLE = 128;

/**
 * What a bundle without secrets packs for one file under `gits/`: these bytes, nothing at all, or, when undefined, the
 * file as it is. A config git cannot read is left out, since what it holds cannot be told; the repository it is from
 * does not work either.
 */
export const bareGitFile = async (relPath: string, absPath: string): Promise<Buffer | "left-out" | undefined> => {
    const inside = /^gits\/[^/]+\/(.+)$/s.exec(relPath)?.[1];
    if (inside === undefined) {
        return undefined;
    }
    if (!(await atTop(inside, absPath))) {
        return QUOTING.test(inside) ? await bareText(absPath) : undefined;
    }
    const name = basename(absPath);
    if (/^config(?:$|[.~])/.test(name)) {
        // `config.lock` and an editor's copies are no part of the repository.
        return name === "config" || name === "config.worktree"
            ? await bareConfig(absPath).then(
                  ({ text }) => Buffer.from(text),
                  (error: unknown) => {
                      if ((error as { code?: unknown }).code !== UNREADABLE) {
                          throw error;
                      }
                      return "left-out" as const;
                  },
              )
            : "left-out";
    }
    return await bareText(absPath);
};

/** A line for each of these repositories whose own config held a sign-in that a bundle without secrets leaves behind. */
export const gitSignIns = async (historyRoot: string, repos: readonly string[]): Promise<BundleManifest["excluded"]> => {
    const told = await Promise.all(
        repos.map(async (id) => {
            const config = join(repoGitDir(historyRoot, id), "config");
            // One git cannot read is left out whole when its turn comes, and names no host.
            const { signIns } = (await pathExists(config)) ? await bareConfig(config).catch(() => ({ signIns: undefined })) : { signIns: undefined };
            const hosts = signIns === undefined || signIns.length === 0 ? "its remote's host" : signIns.join(", ");
            return signIns === undefined
                ? []
                : [
                      {
                          path: relative(historyRoot, config),
                          portability: "secret",
                          note: `The sign-in in this repository's git config stayed behind. Sign in to ${hosts} here before you fetch or push.`,
                      },
                  ];
        }),
    );
    return told.flat();
};
