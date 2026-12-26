import { resolve } from "node:path";
import type { ClassifiedInstall } from "../../environment/runtime-installs.js";
import { flaggedDir, intoOwnFolder } from "./install-folders.js";
import { opt } from "../../opt.js";
import { tokenize } from "../../safety/shell-words.js";

// Anything installed outside /work dies with the container. Every image-scoped install is classified here; the command
// gate records it silently to the runtime-install ledger, and the drift sweep drafts the overlay step. A project
// dependency install is located here (which directory it works on) and decided in project-installs.ts, by where it
// writes and the owner's setting, not by its being an install. A browser install is told the browser is already baked.

// A pip install inside a venv is project scope, not image scope.
const VENV_SCOPED = /(\bsource\s+\S*\/activate\b|\bpython3?\s+-m\s+venv\b|(?:\/|\.)venv\/bin\/(?:pip|python)3?\b)/;
const NODE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NODE_INSTALL_VERBS = new Set([
    "i",
    "install",
    "add",
    "ci",
    "update",
    "up",
    "upgrade",
    "remove",
    "rm",
    "uninstall",
    "prune",
    "dedupe",
    // Rewrites what is already in node_modules, or imports a lockfile into it.
    "rebuild",
    "rb",
    "import",
    // npm's own aliases, typos it accepts included.
    "in",
    "ins",
    "inst",
    "insta",
    "instal",
    "isnt",
    "isnta",
    "isntal",
    "isntall",
    "ic",
]);
// Verbs that add a package; a global uninstall must not enter the ledger.
const NODE_ADD_VERBS = new Set(["i", "install", "add"]);
const OPTION_WITH_VALUE = new Set(["--cwd", "--dir", "--filter", "--prefix", "-C"]);

const shellWords = (command: string): string[] => tokenize(command).flatMap((segment) => segment.words);

const executableOf = (words: readonly string[]): string | undefined => words[0]?.split("/").at(-1);

export const agentCommand = (command: string): string => {
    const words = shellWords(command);
    const wrapper = words.findIndex((word) => word.split("/").at(-1) === "tmux-run");
    if (wrapper === -1) {
        return command;
    }
    const carried = words.indexOf("-c", wrapper + 1);
    if (carried !== -1 && words[carried + 1] !== undefined) {
        return words[carried + 1] as string;
    }
    const session = words.findIndex((word, index) => index > wrapper && word.startsWith("agent-"));
    return session !== -1 && words[session + 1] !== undefined ? (words[session + 1] as string) : command;
};

// One invocation's reading: a package manager's verb, and whether it mutates a project's tree or the image's.
interface ManagerReading {
    readonly project: boolean;
    readonly global: boolean;
}

const NOT_AN_INSTALL: ManagerReading = { project: false, global: false };

// Flags of the node managers that take their value as the next word, which is not the verb.
const NODE_VALUE_FLAGS = new Set([
    ...OPTION_WITH_VALUE,
    "--registry",
    "--workspace",
    "--loglevel",
    "--reporter",
    "--userconfig",
    "--cache",
    "--config",
    "--store-dir",
]);
// Flags that make a manager read or describe instead of write.
const READS_ONLY = new Set(["--help", "-h", "--version", "-v", "--dry-run"]);

const nodeInstallOf = (invocation: readonly string[]): ManagerReading => {
    const words = [...invocation];
    if (words[0] === "corepack") {
        words.shift();
    }
    const executable = words.shift()?.split("/").at(-1);
    if (executable === undefined || !NODE_MANAGERS.has(executable) || words.some((word) => READS_ONLY.has(word))) {
        return NOT_AN_INSTALL;
    }
    const global = words.some((word) => word === "-g" || word === "--global");
    const reading = (project: boolean): ManagerReading => ({ project: project && !global, global: project && global });
    for (let index = 0; index < words.length; index += 1) {
        const word = words[index];
        if (word === undefined) {
            break;
        }
        // npm's `-w` names a workspace; pnpm's is the workspace root, a flag with no value.
        if (NODE_VALUE_FLAGS.has(word) || (executable === "npm" && word === "-w")) {
            index += 1;
            continue;
        }
        if (word.startsWith("-")) {
            continue;
        }
        // `yarn workspace <name> <verb>` runs the verb in that workspace.
        if (executable === "yarn" && word === "workspace") {
            index += 1;
            continue;
        }
        if (word === "audit") {
            return reading(words.slice(index + 1).includes("fix"));
        }
        return reading(NODE_INSTALL_VERBS.has(word) || (executable === "bun" && word === "a"));
    }
    // A bare `yarn` is `yarn install`.
    return executable === "yarn" ? reading(true) : NOT_AN_INSTALL;
};

// Classification: which tools an image-scoped install would put on this container.

// A shell a piped installer would be handed to, and the fetchers that hand it over.
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const FETCHERS = new Set(["curl", "wget"]);
// Verbs of these that operate on a different container's filesystem than this one.
const CONTAINER_RUNNERS = new Set(["docker", "podman", "nerdctl"]);
const CONTAINER_VERBS = new Set(["run", "exec", "build", "buildx", "compose"]);

// Flags whose next word is a value, not a package; shared since the mistake looks the same everywhere.
const VALUE_FLAGS = new Set([
    ...OPTION_WITH_VALUE,
    "--version",
    "--vers",
    "--git",
    "--branch",
    "--tag",
    "--rev",
    "--root",
    "--features",
    "-F",
    "--registry",
    "--index",
    "--target",
    "-j",
    "--jobs",
    "--profile",
    "-t",
    "-o",
    "-r",
    "--python",
]);

// Bare package words after a verb; flags and value-flag values are skipped.
const packagesAfter = (words: readonly string[], start: number): string[] => {
    const packages: string[] = [];
    for (let index = start; index < words.length; index += 1) {
        const word = words[index];
        if (word === undefined) {
            break;
        }
        if (VALUE_FLAGS.has(word)) {
            index += 1;
            continue;
        }
        if (word.startsWith("-")) {
            continue;
        }
        packages.push(word);
    }
    return packages;
};

// What can be a package name at all, checked once on the finished name. A word that fails this is shell syntax or a
// path, not a package; digit-only names are rejected too.
const TOOL_NAME = /^@?[A-Za-z0-9][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9][A-Za-z0-9._+-]*)*$/;
const named = (tool: string): boolean => TOOL_NAME.test(tool) && /[A-Za-z]/.test(tool);

// `pkg@1.2` becomes pkg, `@scope/pkg@1.2` becomes @scope/pkg; a bare scope's own @ sits at position 0 and survives.
const withoutVersion = (name: string): string => {
    const at = name.lastIndexOf("@");
    return at > 0 ? name.slice(0, at) : name;
};

// `pillow==9.5` or `requests>=2` becomes the name pip resolves.
const withoutSpecifier = (name: string): string => name.split(/[=<>~!]/, 1)[0] ?? name;

// pip's and uv's flags that act on a package already installed: upgrade, reinstall, ignore what is there; `-qU` counts.
const PIP_REPLACES = /^(?:--upgrade|--force-reinstall|--ignore-installed|--reinstall|-[A-Za-z]*[UI][A-Za-z]*)$/;

// The packages a pip install names, each marked where it may change one that is already there.
const pipPackages = (words: readonly string[], start: number): ClassifiedInstall[] => {
    const replacesAll = words.some((word) => PIP_REPLACES.test(word));
    return packagesAfter(words, start).map((spec) => {
        const tool = withoutSpecifier(spec);
        return { kind: "pip", tool, ...opt("replaces", replacesAll || tool !== spec ? (true as const) : undefined) };
    });
};

// npx and `pnpm exec` are transparent wrappers; the tool being run sits after them.
// `python -m pip …` is pip: the spelling changes nothing about what it installs, or where.
const pipOf = (words: readonly string[]): string[] | undefined =>
    /^python[\d.]*$/.test(words[0]?.split("/").at(-1) ?? "") && words[1] === "-m" && /^pip3?$/.test(words[2] ?? "")
        ? ["pip", ...words.slice(3)]
        : undefined;

const unwrapped = (words: string[]): string[] => {
    let current = words;
    for (;;) {
        const pip = pipOf(current);
        if (pip !== undefined) {
            return pip;
        }
        const head = current[0]?.split("/").at(-1);
        if (head === "npx") {
            current = current.slice(1).filter((word, index) => !(index === 0 && word.startsWith("-")) && word !== "--yes" && word !== "-y");
            continue;
        }
        if ((head !== undefined && NODE_MANAGERS.has(head)) || head === "corepack") {
            const exec = current.indexOf("exec");
            if (exec !== -1) {
                current = current.slice(exec + 1);
                continue;
            }
        }
        return current;
    }
};

// Undefined for an install into a folder of its own, as for no executable at all: neither reaches this container's PATH.
const imageExecutable = (words: readonly string[]): string | undefined => {
    const executable = executableOf(words);
    return executable === undefined || intoOwnFolder(executable, words) ? undefined : executable;
};

// Every tool an image-scoped install would put on the container, as (kind, tool) pairs the ledger merges on. Precision
// over recall: a miss costs one session's memory, a false entry costs the ledger its meaning.
export const classifyImageInstalls = (command: string): ClassifiedInstall[] => {
    const effective = agentCommand(command);
    const segments = tokenize(effective);
    // Checked on parsed segments, so a quoted `docker run` cannot silence a real install next to it.
    if (segments.some((segment) => CONTAINER_RUNNERS.has(executableOf(segment.words) ?? "") && CONTAINER_VERBS.has(segment.words[1] ?? ""))) {
        return [];
    }
    const venv = VENV_SCOPED.test(effective);
    const found: ClassifiedInstall[] = [];
    const addInstall = (install: ClassifiedInstall): void => {
        if (!named(install.tool)) {
            return;
        }
        const known = found.findIndex((entry) => entry.kind === install.kind && entry.tool === install.tool);
        if (known === -1) {
            found.push(install);
        } else if (install.replaces === true) {
            found[known] = install;
        }
    };
    const add = (kind: ClassifiedInstall["kind"], tool: string): void => addInstall({ kind, tool });

    // `curl | sh` read as adjacency between segments; a missed pipe is a pipe the shell never ran.
    for (const [index, segment] of segments.entries()) {
        const next = segments[index + 1];
        if (segment.next !== "|" || next === undefined) {
            continue;
        }
        if (!FETCHERS.has(executableOf(segment.words) ?? "") || !SHELLS.has(executableOf(next.words) ?? "")) {
            continue;
        }
        const url = /https?:\/\/([^/\s'"]+)/.exec(segment.words.join(" "));
        add("other", url?.[1] ?? "shell-installer");
    }

    for (const segment of segments) {
        const words = unwrapped([...segment.words]);
        const executable = imageExecutable(words);
        if (executable === undefined) {
            continue;
        }
        if (/^apt(?:-get)?$/.test(executable)) {
            const verb = words.indexOf("install");
            if (verb !== -1 && !words.some((word) => ["-s", "--simulate", "--dry-run", "--download-only", "--print-uris"].includes(word))) {
                for (const tool of packagesAfter(words, verb + 1)) {
                    add("apt", tool);
                }
            }
        } else if (/^pip3?$/.test(executable) && !venv) {
            if (words[1] === "install" && !words.includes("-r") && !words.includes("--requirement")) {
                for (const install of pipPackages(words, 2)) {
                    addInstall(install);
                }
            }
        } else if (executable === "uv") {
            // Without --system a uv pip install goes into the project's own environment (projectInstallsOf).
            if (words[1] === "pip" && words[2] === "install" && words.includes("--system") && !words.includes("-r") && !words.includes("--requirement")) {
                for (const install of pipPackages(words, 3)) {
                    addInstall(install);
                }
            }
        } else if (executable === "playwright") {
            if (words[1] === "install") {
                const browsers = packagesAfter(words, 2);
                for (const tool of browsers.length > 0 ? browsers : ["chromium"]) {
                    add("playwright", tool);
                }
            }
        } else if (executable === "rustup") {
            if (words[1] === "target" && words[2] === "add") {
                for (const tool of packagesAfter(words, 3)) {
                    add("rustup-target", tool);
                }
            } else if ((words[1] === "component" && words[2] === "add") || (words[1] === "toolchain" && words[2] === "install")) {
                for (const tool of packagesAfter(words, 3)) {
                    add("other", `rustup-${words[1]}-${tool}`);
                }
            }
        } else if (executable === "cargo") {
            if (words[1] === "install") {
                for (const tool of packagesAfter(words, 2)) {
                    add("cargo", withoutVersion(tool));
                }
            }
        } else if (executable === "go") {
            if (words[1] === "install") {
                for (const tool of packagesAfter(words, 2).filter((word) => word.includes("@"))) {
                    add("go", withoutVersion(tool).split("/").at(-1) ?? tool);
                }
            }
        } else if (executable === "gem" || executable === "pipx") {
            if (words[1] === "install") {
                for (const tool of packagesAfter(words, 2)) {
                    add(executable, tool);
                }
            }
        } else if (executable === "dpkg") {
            // A local .deb is not necessarily in any repo; no apt step follows from it mechanically.
            if (words.includes("-i") || words.includes("--install")) {
                for (const tool of words.filter((word) => word.endsWith(".deb"))) {
                    add("other", tool.split("/").at(-1)?.split("_")[0] ?? tool);
                }
            }
        } else if (executable === "nvm") {
            if (words[1] === "install") {
                add("other", "nvm");
            }
        } else if (NODE_MANAGERS.has(executable) || executable === "corepack") {
            const bare = words[0] === "corepack" ? words.slice(1) : words;
            const global = bare.some((word) => word === "-g" || word === "--global");
            const verb = bare.findIndex((word, index) => index > 0 && NODE_ADD_VERBS.has(word));
            if (global && verb !== -1) {
                for (const tool of packagesAfter(bare, verb + 1)) {
                    add("npm", withoutVersion(tool));
                }
            }
        }
    }
    return found;
};

// One project-dependency install a command runs, and where: the directory the shell stands in when it gets there, or
// the one the manager's own flag names.
export interface ProjectInstall {
    readonly dir: string;
    readonly ecosystem: "node" | "python";
}

// Flags that point a manager at another project than the one the shell stands in.
const NODE_DIR_FLAGS = new Set(["--dir", "-C", "--prefix", "--cwd"]);
const PYTHON_DIR_FLAGS = new Set(["--directory", "--project", "-C"]);
const PYTHON_MANAGER = /^(?:poetry\s+(?:install|add|remove|update|sync)|pipenv\s+(?:install|uninstall|sync|update))\b/;
const VENV_PIP = /^(?:\S*\/)?pip3?\s+(?:install|uninstall)\b/;

// A `cd` moves the shell for the rest of the line; `~` and `-` are not followed, since neither names a place this can
// resolve, and neither is anything built by the shell (`$REPO`, `$(git rev-parse --show-toplevel)`, a glob): the install is
// then read where the shell stood before.
const moved = (current: string, target: string | undefined): string =>
    target === undefined || target === "-" || target.startsWith("~") || /[$`*?]/.test(target) ? current : resolve(current, target);

// uv's options that take their value as the next word, which is not the verb.
const UV_VALUE_FLAGS = new Set(["--directory", "--project", "--python", "-p", "--config-file", "--cache-dir", "--color"]);

// What a `uv …` invocation does to a project: `sync`, `add` and `remove` change its environment, and so does `uv pip`
// without --system, which installs into the project's own. With --system it is the image's (classifyImageInstalls).
const uvInstalls = (words: readonly string[]): boolean => {
    const verbs: string[] = [];
    for (let index = 1; index < words.length; index += 1) {
        const word = words[index] as string;
        if (UV_VALUE_FLAGS.has(word)) {
            index += 1;
        } else if (!word.startsWith("-")) {
            verbs.push(word);
        }
    }
    const [verb, sub] = verbs;
    if (verb === "pip") {
        return ["install", "uninstall", "sync"].includes(sub ?? "") && !words.includes("--system");
    }
    return verb === "sync" || verb === "add" || verb === "remove";
};

// The script a shell wrapper runs (`bash -c '…'`, `sh -lc '…'`, `eval '…'`), which is a command line of its own; already
// unquoted off the tokenizer. Combined flags count (`-lc`), since that is the spelling Codex wraps every command in.
export const shellScriptOf = (words: readonly string[]): string | undefined => {
    const executable = executableOf(words);
    if (executable === "eval") {
        return words.slice(1).join(" ");
    }
    if (!SHELLS.has(executable ?? "")) {
        return undefined;
    }
    const flag = words.findIndex((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word));
    return flag === -1 ? undefined : words[flag + 1];
};

// How deep wrappers are followed; a script that wraps itself is not read forever.
const SCRIPT_DEPTH = 4;

const installsIn = (command: string, cwd: string, venvScoped: boolean, wrapped: number): ProjectInstall[] => {
    const found: ProjectInstall[] = [];
    let current = cwd;
    // Where the shell stood outside each group it is inside, and what `pushd` left to `popd`.
    const outside: string[] = [];
    const pushed: string[] = [];
    let depth = 0;
    for (const segment of tokenize(command)) {
        for (; depth < segment.depth; depth += 1) {
            outside.push(current);
        }
        for (; depth > segment.depth; depth -= 1) {
            current = outside.pop() ?? current;
        }
        const words = segment.words;
        const executable = executableOf(words);
        if (executable === "cd" || executable === "pushd") {
            if (executable === "pushd") {
                pushed.push(current);
            }
            current = moved(current, words[1]);
            continue;
        }
        if (executable === "popd") {
            current = pushed.pop() ?? current;
            continue;
        }
        const script = shellScriptOf(words);
        if (script !== undefined) {
            // Its own shell: what it `cd`s into is not where this one stands afterwards.
            found.push(
                ...(wrapped < SCRIPT_DEPTH ? installsIn(agentCommand(script), current, venvScoped || VENV_SCOPED.test(script), wrapped + 1) : []),
            );
            continue;
        }
        if (words.some((word) => READS_ONLY.has(word))) {
            continue;
        }
        const pip = pipOf(words) ?? words;
        if (nodeInstallOf(words).project) {
            found.push({ dir: moved(current, flaggedDir(words, NODE_DIR_FLAGS)), ecosystem: "node" });
        } else if (executable === "uv" ? uvInstalls(words) : (venvScoped && VENV_PIP.test(pip.join(" "))) || PYTHON_MANAGER.test(words.join(" "))) {
            found.push({ dir: moved(current, flaggedDir(words, PYTHON_DIR_FLAGS)), ecosystem: "python" });
        }
    }
    return found;
};

// Every project install the command runs, in order. Precision over recall like the image classifier, but in the other
// direction: a miss here lets an install run unprepared, so every spelling the deny used to catch is still caught, and
// so are the ones behind a wrapper (`bash -c`, `time`, `xargs`, `eval`), a manager's own option values and its aliases.
export const projectInstallsOf = (command: string, cwd: string): ProjectInstall[] => {
    const effective = agentCommand(command);
    return installsIn(effective, cwd, VENV_SCOPED.test(effective), 0);
};

// Bash results arrive as a plain string, a stdout/stderr record, or the SDK's content array; reads all three rather
// than betting on one. Exported so a second reader shares this instead of learning a fourth shape separately.
export const toolResultText = (response: unknown): string => {
    if (typeof response === "string") {
        return response;
    }
    if (response === null || typeof response !== "object") {
        return "";
    }
    const { stdout, stderr, content } = response as { stdout?: unknown; stderr?: unknown; content?: unknown };
    const parts = [stdout, stderr].filter((part) => typeof part === "string");
    if (Array.isArray(content)) {
        parts.push(...content.map((entry) => (entry as { text?: unknown }).text).filter((text) => typeof text === "string"));
    }
    return parts.join("\n");
};
