import { AsyncLocalStorage } from "node:async_hooks";
import { join, relative } from "node:path";
import { queueOnFile, readTextIfExists } from "@intentic/base/fs";
import { within } from "@intentic/base/async";
import { defaultGit, type GitRunner, withCommandBounds } from "@intentic/base/git";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { sandboxRouteFor } from "@intentic/sandbox-contract";
import { isJsonObject } from "@intentic/sandbox-contract/documents";
import { VERSIONED_STATE_PATHS } from "@intentic/sandbox-contract/state/workspace-state";
import type { Context, Next } from "hono";
import type { AppEnv } from "../../app-env.js";
import { onDocumentWritten } from "../../store/evolution/document-writes.js";
import { type SettingsVersionHost, withRepoCommit } from "./settings-versions.js";

// WHICH WRITES TO THE TRACKED CONFIG FILES (.intentic/config/, VERSIONED_STATE_PATHS) ARE COMMITTED AS THEY LAND
// (settings-versions.ts says why). Two kinds:
// - A document's, by its store's own announcement (store/evolution/document-writes.ts), whoever wrote it: until 2026-12-21 each
//   page wrapped its write or was listed by route, and a writer with no page (an extension updating itself, an account an
//   agent opened, an automation its own run switched off) left the file dirty in the owner's checkout, where a land
//   touching it was refused.
// - A file's that no document describes (a skill, a role's kit, a Dockerfile, an extension's folder, the safety policy),
//   by the route that writes it, listed below under what its commit is called, or, where the write outlives its request,
//   by the work that makes it (committingConfigWrites): an app installed from the Apps view was declared by a job after
//   its press was answered, and left environment.custom.Dockerfile uncommitted for good (to 2026-12-31).
// A request's writes are one commit, made before it is answered, so the Changes view the page refreshes next is already
// clean; any other write is committed on its own. A file that already held uncommitted edits stays theirs, uncommitted.
export const CONFIG_WRITES = new Map<string, string>([
    ["skills.save", "skill"],
    ["skills.remove", "skill removed"],
    ["roles.remove", "role removed"],
    ["roles.savePrompt", "role prompt"],
    ["roles.saveSkill", "role skill"],
    ["roles.removeSkill", "role skill removed"],
    ["safety.setPolicy", "safety policy"],
    ["extensions.create", "extension created"],
    ["extensions.remove", "extension removed"],
    // A card answered: an environment step approved or declined writes its Dockerfile.
    ["needs.answer", "card answered"],
    // An agent's environment proposal arrives as a draft in environment.d/.
    ["needs.ask", "environment proposal"],
    ["environment.approve", "environment approved"],
    ["environment.reject", "environment rejected"],
    ["environment.decideRuntimeInstall", "environment runtime install"],
    ["environment.remove", "environment step removed"],
]);

// The tracked config paths git reports as differing from HEAD in the main checkout (staged, unstaged, untracked, both
// sides of a rename), or undefined when git cannot say.
const changedAmong = async (dir: string, git: GitRunner): Promise<ReadonlySet<string> | undefined> => {
    try {
        const { stdout } = await git(dir, ["status", "--porcelain", "-z", "--untracked-files=all", "--", ...VERSIONED_STATE_PATHS]);
        const entries = stdout.split("\0");
        const changed = new Set<string>();
        for (let index = 0; index < entries.length; index += 1) {
            const entry = entries[index] ?? "";
            if (entry === "") {
                continue;
            }
            changed.add(entry.slice(3));
            // A rename or copy is followed by its source, which changed too.
            if (entry.startsWith("R") || entry.startsWith("C")) {
                index += 1;
                changed.add(entries[index] ?? "");
            }
        }
        changed.delete("");
        return changed;
    } catch {
        // a doubt is the answer, and the caller acts on it by committing nothing
        return undefined;
    }
};

// The texts each document's file has held since the last one git was seen holding, by its path on disk: the text the first
// of the stores' writes replaced, then what each write left. Git holding any of them says nothing but the stores has
// touched the file since, so what it holds now is the app's to commit.
const heldTexts = new Map<string, readonly (string | undefined)[]>();

// The documents a request has written so far; no longer added to once it is answered, though work it left running still
// carries this context.
interface RequestWrites {
    answered: boolean;
    readonly documents: Set<string>;
}
const requests = new AsyncLocalStorage<RequestWrites>();

const headText = async (dir: string, path: string, git: GitRunner): Promise<string | undefined> => {
    const { stdout: tracked } = await git(dir, ["ls-tree", "--name-only", "HEAD", "--", path]);
    return tracked === "" ? undefined : (await git(dir, ["cat-file", "blob", `HEAD:${path}`])).stdout;
};

// What committing the document at `path` would record, in words; undefined where git holds it already, or where the file
// (or the index) held an edit the stores did not make, which is somebody else's to commit.
const unrecorded = async (dir: string, path: string, git: GitRunner): Promise<string | undefined> => {
    const file = join(dir, path);
    const { stdout: staged } = await git(dir, ["diff", "--cached", "--name-only", "HEAD", "--", path]);
    const head = await headText(dir, path, git);
    const texts = heldTexts.get(file) ?? [];
    const untouched = staged === "" && (await readTextIfExists(file)) === texts.at(-1);
    const at = untouched ? texts.lastIndexOf(head) : -1;
    if (at === -1) {
        heldTexts.delete(file);
        return undefined;
    }
    heldTexts.set(file, texts.slice(at));
    return at === texts.length - 1 ? undefined : changeIn(path, head, texts.at(-1));
};

// A stored file's parts by name: a list's entries by their id, an object's values by key.
const partsOf = (text: string | undefined): ReadonlyMap<string, string> => {
    const value: JsonValue = parseJsonOr(text ?? "", {});
    const parts = Array.isArray(value) ? value.map((entry): [string, JsonValue] => [idOf(entry), entry]) : Object.entries(value ?? {});
    return new Map(parts.map(([name, part]) => [name, JSON.stringify(part)]));
};

const idOf = (entry: JsonValue): string => (isJsonObject(entry) && typeof entry["id"] === "string" ? entry["id"] : "");

const NAMED_PARTS = 3;

// "nightly-review, weekly removed in automations.json": a commit's own account of itself, read off the file, since the
// writers that need one most have no page to name it.
const changeIn = (path: string, before: string | undefined, after: string | undefined): string => {
    // Below `.intentic/config/`, where every tracked document is.
    const file = path.split("/").slice(2).join("/");
    if (after === undefined) {
        return `${file} removed`;
    }
    const was = partsOf(before);
    const now = partsOf(after);
    const changed = [...new Set([...was.keys(), ...now.keys()])].filter((name) => name !== "" && was.get(name) !== now.get(name));
    if (changed.length === 0) {
        return file;
    }
    const named = changed.slice(0, NAMED_PARTS).map((name) => (now.has(name) ? name : `${name} removed`));
    const more = changed.length > NAMED_PARTS ? ` and ${String(changed.length - NAMED_PARTS)} more` : "";
    return `${named.join(", ")}${more} in ${file}`;
};

// One commit of `documents` still unrecorded, and of `files`, under the request's subject or what the documents say. The
// documents' own queues are held through it: a write between staging a file and committing it would leave the index on
// the older text, which then reads as somebody's staged edit.
const commitWrites = (services: SettingsVersionHost, documents: readonly string[], files: readonly string[], subject: string | undefined, git: GitRunner): Promise<boolean> =>
    withRepoCommit(services, "root", git, (dir, commit) =>
        documents.reduceRight<() => Promise<boolean>>(
            (inner, path) => () => queueOnFile(join(dir, path), inner),
            async () => {
                const paths = [...files];
                const changes: string[] = [];
                for (const path of documents) {
                    const change = await unrecorded(dir, path, git);
                    if (change !== undefined) {
                        paths.push(path);
                        changes.push(change);
                    }
                }
                return commit(paths, `Settings: ${subject ?? changes.join("; ")}`);
            },
        )(),
    );

// How long a request waits for its commit, and how long the commit itself may take: far past the slowest seen (a git
// takes milliseconds here, 1 to 2 minutes on a machine twenty times over its cores), so only a git that hangs is met by
// them. The write itself is on disk already, and its next one takes an uncommitted one along.
const ANSWER_WITHIN_MS = 15_000;
const COMMIT_WITHIN_MS = 5 * 60_000;

// Runs a commit where a request waits for it, and answers once it is made or `ANSWER_WITHIN_MS` have passed. While the boot
// still works on the repositories it is made after that instead: two gits on one index refuse or undo each other, and a
// setting saved then must not wait for a git that may not answer.
const beforeAnswer = async (services: SettingsVersionHost, commit: () => Promise<boolean>): Promise<void> => {
    const bounded = (): Promise<boolean> => withCommandBounds(() => ({ limitMs: COMMIT_WITHIN_MS }), commit);
    if (services.boot?.isOpen("agents") === false) {
        void services.boot.opened("agents").then(bounded);
        return;
    }
    await within(bounded, ANSWER_WITHIN_MS, undefined, { unref: true });
};

/** Commits every tracked document a store writes from now on, until the returned stop. */
export const commitDocumentWrites = (services: SettingsVersionHost, git: GitRunner = defaultGit): (() => void) =>
    onDocumentWritten(({ document, path: file, before, after }) => {
        const path = relative(services.agentWorktrees.mainDir("root"), file);
        // The same document in another checkout is that conversation's work.
        if (path !== document.path && !path.startsWith(`${document.path}/`)) {
            return;
        }
        const texts = heldTexts.get(file) ?? [];
        // A text the last write did not leave is an edit made in between: what stood before it no longer answers for the file.
        heldTexts.set(file, texts.length > 0 && texts.at(-1) === before ? [...texts, after] : [before, after]);
        const request = requests.getStore();
        if (request === undefined || request.answered) {
            // Never awaited by the write: a writer holding the repo lock would wait for itself.
            void beforeAnswer(services, () => commitWrites(services, [path], [], undefined, git));
        } else {
            request.documents.add(path);
        }
    });

// Runs `run` and commits what it wrote: the documents, and, given a subject and a `run` that went well, the tracked files
// that started differing from HEAD meanwhile.
const committing = async <T>(services: SettingsVersionHost, subject: string | undefined, git: GitRunner, run: () => Promise<T>, wentWell: () => boolean): Promise<T> => {
    const dir = services.agentWorktrees.mainDir("root");
    const before = subject === undefined ? undefined : await changedAmong(dir, git);
    const request: RequestWrites = { answered: false, documents: new Set() };
    try {
        return await requests.run(request, run);
    } finally {
        request.answered = true;
        const after = before === undefined || !wentWell() ? undefined : await changedAmong(dir, git);
        // A document answers for itself, above.
        const files = [...(after ?? [])].filter((path) => before?.has(path) === false && !heldTexts.has(join(dir, path)));
        if (request.documents.size > 0 || files.length > 0) {
            await beforeAnswer(services, () => commitWrites(services, [...request.documents], files, subject, git));
        }
    }
};

/**
 * Runs `work` and commits the tracked config files it wrote as "Settings: <subject>", as a listed route's are: for a write
 * to a file no document describes made where no request waits for it (an app's install, a copy from another sandbox). Kept
 * to the write itself, since whatever else starts differing from HEAD while it runs is committed with it. Work that
 * throws leaves its files uncommitted.
 */
export const committingConfigWrites = async <T>(services: SettingsVersionHost, subject: string, work: () => Promise<T>, git: GitRunner = defaultGit): Promise<T> => {
    let done = false;
    return await committing(
        services,
        subject,
        git,
        async () => {
            const result = await work();
            done = true;
            return result;
        },
        () => done,
    );
};

// The middleware: below authentication, so a refused request costs no git call. It commits the documents the request
// wrote and, for a listed route that succeeded, the tracked files that started differing from HEAD while it ran.
export const commitConfigWrites =
    (services: SettingsVersionHost, routes: ReadonlyMap<string, string> = CONFIG_WRITES, git: GitRunner = defaultGit) =>
    async (c: Context<AppEnv>, next: Next): Promise<void> => {
        const route = sandboxRouteFor(c.req.method, c.req.path);
        const subject = route === undefined ? undefined : routes.get(route.name);
        await committing(services, subject, git, next, () => c.res.status < 400);
    };
