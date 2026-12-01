import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { STATE_DIR } from "@intentic/constants";
import type { InstallOwner } from "@intentic/sandbox-contract/schemas/environment";
import { runCheck } from "../../workload/run-check.js";
import { named } from "../auto-drafts.js";

// Which workspace files install a ledger tool themselves, so the card can say "the repo already handles this" instead of
// asking the owner to bake it. Two kinds of file count, by name alone:
// - a script (shell, Makefile, justfile): it puts the tool back whenever a run needs it, the way a build script's
//   "install cargo-zigbuild when missing" fallback does, so the image does not have to.
// - a project's own Dockerfile: it installs the tool for that project's image; a session that installed it here was
//   building or testing that project outside its container.
// Comments do not count, and neither does a mention outside an install command: a tool must be an argument of one.
// The sandbox's own overlay and drafts under .intentic/ are left out, or every auto-draft would count as its own owner.

// Read by name; ripgrep's globs, so the walk never opens anything else.
const IMAGE_GLOBS = ["Dockerfile", "*.Dockerfile", "Dockerfile.*", "*.dockerfile", "Containerfile"];
const SCRIPT_GLOBS = ["*.sh", "*.bash", "Makefile", "*.mk", "justfile", "Justfile"];
const SKIPPED_GLOBS = [`!**/${STATE_DIR}/**`, "!/refs/**", "!**/node_modules/**"];
// Bounds the walk on a huge workspace: a file this big is generated, and this many candidates is more than any repo's
// scripts and Dockerfiles together.
const MAX_FILE_SIZE = "512K";
const MAX_FILES = 2_000;
const WALK_TIMEOUT_MS = 30_000;
// The listing's own bytes: a path per line, so MAX_FILES of them with room to spare.
const LISTING_BYTES = 1024 * 1024;

const isImageFile = (path: string): boolean => {
    const name = basename(path).toLowerCase();
    return name === "dockerfile" || name === "containerfile" || name.endsWith(".dockerfile") || name.startsWith("dockerfile.");
};

// A file's commands as written, one per logical line: comments dropped, `\` continuations joined, so a Dockerfile's
// `RUN apt-get install -y \` with its packages on the lines below reads as one command.
const logicalLines = (content: string): string[] => {
    const lines: string[] = [];
    let carry = "";
    for (const raw of content.split("\n")) {
        const line = raw.trim();
        if (line.startsWith("#")) {
            continue;
        }
        if (line.endsWith("\\")) {
            carry += `${line.slice(0, -1)} `;
            continue;
        }
        lines.push(carry + line);
        carry = "";
    }
    if (carry !== "") {
        lines.push(carry);
    }
    return lines;
};

// An installer named, then (past any flags and subcommands) its install verb; what follows the verb is what it installs.
// `rustup target add`, `apk add`, `pacman -S`, `npx playwright install` read the same way.
const INSTALL =
    /(?:^|[\s(])(?:sudo\s+)?(?:apt-get|apt|aptitude|cargo|rustup|npm|pnpm|yarn|pip3?|pipx|uv|gem|go|playwright|apk|dnf|yum|brew|pacman|zypper)\s+(?:\S+\s+)*?(?:install|add|-S\w*)(\s.*|$)/;

// What a command installs, as text to look a tool name up in; each `&&`, `||`, `;` or `|` stage is its own command.
const installedText = (line: string): string[] =>
    line.split(/&&|\|\||;|\|/).flatMap((stage) => {
        const match = INSTALL.exec(stage);
        return match?.[1] === undefined ? [] : [match[1]];
    });

// The owners among files already read, scripts before Dockerfiles (a script is the stronger "the repo handles it") and
// by path within each, one per tool. Pure, so the matching is tested without a walk.
export const ownersIn = (files: readonly { readonly path: string; readonly content: string }[], tools: readonly string[]): InstallOwner[] => {
    const ordered = files
        .map((file) => ({ ...file, image: isImageFile(file.path) }))
        .toSorted((left, right) => Number(left.image) - Number(right.image) || left.path.localeCompare(right.path));
    const owners = new Map<string, InstallOwner>();
    for (const file of ordered) {
        const installed = logicalLines(file.content).flatMap(installedText);
        if (installed.length === 0) {
            continue;
        }
        for (const tool of tools) {
            if (!owners.has(tool) && installed.some((text) => named(text, tool))) {
                owners.set(tool, { tool, path: file.path, image: file.image });
            }
        }
    }
    return [...owners.values()];
};

// Lists the candidate files with ripgrep (ignore files honoured, hidden directories skipped), then reads them. Undefined
// when the walk could not run (no rg, a timeout, an error of rg's own): nothing is known then, which is not the same as
// nothing found, so the caller keeps what it knew before.
export const findInstallOwners = async (root: string, tools: readonly string[], rgPath = "rg"): Promise<InstallOwner[] | undefined> => {
    if (tools.length === 0) {
        return [];
    }
    const globs = [...IMAGE_GLOBS, ...SCRIPT_GLOBS, ...SKIPPED_GLOBS].flatMap((glob) => ["-g", glob]);
    const ran = await runCheck({
        argv: [rgPath, "-l", "-i", "--max-filesize", MAX_FILE_SIZE, ...globs, "-e", "\\b(install|add)\\b|\\s-S", "."],
        cwd: root,
        timeoutMs: WALK_TIMEOUT_MS,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: LISTING_BYTES,
    });
    // rg's own 1 is "nothing matched"; any other ending is a walk that did not happen.
    if (ran.exitCode === 1) {
        return [];
    }
    if (ran.exitCode !== 0) {
        return undefined;
    }
    const paths = ran.stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.replace(/^\.\//, ""))
        .slice(0, MAX_FILES);
    // A file gone between the listing and the read is simply not an owner; any other read failure is thrown.
    const files = await Promise.all(paths.map(async (path) => ({ path, content: (await readFile(join(root, path), "utf8").catch(undefinedIfMissing)) ?? "" })));
    return ownersIn(files, tools);
};
