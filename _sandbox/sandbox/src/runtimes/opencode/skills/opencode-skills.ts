import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { OpenCodeClient } from "@opencode/client";
import { SKILL_FILE } from "../../../skill-file.js";
import { lookOnEvents, type OpenCodeEvents } from "../opencode-events.js";

// Skills added or removed while the shared `opencode serve` runs. OpenCode 2 keeps one location per directory a turn
// runs in, and each reads every skill root as it starts; a turn's prompt waits for that, so the first turn in a directory
// is offered every skill on disk. After that the location's watcher rescans the roots on a change (checked against
// 2.4.2, its `opencode.config.skill` plugin), but late: it debounces 100ms before it rescans, so a prompt sent right
// after a skill was written went out with the skills as they were (2026-12-04, the runtime conformance suite's
// skillDiscovery). Restarting the server, or its `location.reload`, which rebuilds every location's services under turns
// still running on them, costs more than letting the watcher finish. So before a turn the daemon lists the roots (a
// readdir and a stat per skill), and where they changed since the turn's directory last ran, waits until OpenCode lists
// the change there: asked once, then again each time OpenCode says a location re-read its skills (`skill.updated`, sent
// as the rescan lands; checked against 2.4.5).

// How long a turn waits for OpenCode to list a changed skill set before it goes ahead without it.
const SKILL_SYNC_TIMEOUT_MS = 5_000;

// One skill on disk: the id OpenCode keys it by (its folder's name) and its SKILL.md.
interface SkillEntry {
    readonly id: string;
    readonly path: string;
    // Changes whenever the file is written.
    readonly stamp: string;
}

export interface SkillListing {
    // Equal for two listings only when no skill was added, removed or rewritten between them.
    readonly fingerprint: string;
    readonly entries: readonly SkillEntry[];
}

// One root's skills: each folder directly under it (or a link to one) holding a SKILL.md, as the daemon lays skills out.
// Dot-folders are skipped as OpenCode skips them. A root that does not exist yet holds none.
const rootEntries = async (root: string): Promise<SkillEntry[]> => {
    const names = (await readdir(root).catch(undefinedIfMissing)) ?? [];
    const found = await Promise.all(
        names
            .filter((name) => !name.startsWith("."))
            .map(async (name): Promise<SkillEntry | undefined> => {
                const path = join(root, name, SKILL_FILE);
                const info = await stat(path).catch(undefinedIfMissing);
                return info?.isFile() === true ? { id: name, path, stamp: `${String(info.mtimeMs)}:${String(info.size)}` } : undefined;
            }),
    );
    return found.filter((entry) => entry !== undefined);
};

/** Every skill under the roots, with the fingerprint that says whether anything changed since the last listing. */
export const readSkillListing = async (roots: readonly string[]): Promise<SkillListing> => {
    const entries = (await Promise.all(roots.map(rootEntries))).flat().toSorted((a, b) => a.path.localeCompare(b.path));
    return { fingerprint: entries.map((entry) => `${entry.path}\t${entry.stamp}`).join("\n"), entries };
};

/** Whether the skills on disk differ from those a directory last ran with. */
export const skillsChanged = (held: SkillListing, now: SkillListing): boolean => held.fingerprint !== now.fingerprint;

// OpenCode lists a SKILL.md only when it opens with a frontmatter block (2.4.2 skips one without, and needs nothing in
// the block); one it skips is not waited for. Only the first line is read; one removed since it was listed is not there.
const hasFrontmatter = async (path: string): Promise<boolean> => {
    const file = await open(path).catch(undefinedIfMissing);
    if (file === undefined) {
        return false;
    }
    try {
        const head = Buffer.alloc(8);
        const { bytesRead } = await file.read(head, 0, head.length, 0);
        return /^---\r?\n/u.test(head.subarray(0, bytesRead).toString("utf8"));
    } finally {
        await file.close();
    }
};

// What OpenCode must list once the watcher has read a change.
export interface SkillExpectation {
    // Each skill added or rewritten since, by id. One left as it was is not waited for: had OpenCode refused it, waiting
    // would not change that.
    readonly ids: ReadonlySet<string>;
    // Each SKILL.md since removed, which OpenCode must have let go.
    readonly gone: ReadonlySet<string>;
}

export const skillExpectation = async (held: SkillListing, now: SkillListing): Promise<SkillExpectation> => {
    const before = new Set(held.entries.map((entry) => `${entry.path}\t${entry.stamp}`));
    const changed = now.entries.filter((entry) => !before.has(`${entry.path}\t${entry.stamp}`));
    const offered = await Promise.all(changed.map(async (entry) => ((await hasFrontmatter(entry.path)) ? [entry.id] : [])));
    const present = new Set(now.entries.map((entry) => entry.path));
    return { ids: new Set(offered.flat()), gone: new Set(held.entries.map((entry) => entry.path).filter((path) => !present.has(path))) };
};

/** Whether what OpenCode lists meets the expectation. */
export const skillsHeld = (listed: readonly { readonly id: string; readonly path: string }[], want: SkillExpectation): boolean => {
    const ids = new Set(listed.map((skill) => skill.id));
    return [...want.ids].every((id) => ids.has(id)) && !listed.some((skill) => want.gone.has(skill.path));
};

// `held` once OpenCode lists the expectation, `behind` if it still does not by the deadline, `unknown` if it could not be
// asked (an OpenCode whose skill listing fails, or whose stream is gone, is not waited on).
export type SkillSync = "held" | "behind" | "unknown";

// A server as a skill wait needs it: its client to list with, and its event stream to hear each rescan on.
export interface SkillServer {
    readonly client: OpenCodeClient;
    readonly events: Pick<OpenCodeEvents, "listen">;
}

/**
 * Lists OpenCode's skills for one directory, and again on each rescan any location reports (a rescan is rare, and one
 * location's path need not be spelled as the turn's), until they meet the expectation or the time runs out.
 */
const awaitSkills = async (
    { client, events }: SkillServer,
    directory: string,
    want: SkillExpectation,
    timeoutMs: number = SKILL_SYNC_TIMEOUT_MS,
): Promise<SkillSync> => {
    try {
        const outcome = await lookOnEvents(
            events,
            (event) => event.type === "skill.updated",
            async () => (skillsHeld((await client.skill.list({ location: { directory } })).data, want) ? true : undefined),
            timeoutMs,
        );
        return outcome.kind === "found" ? "held" : outcome.kind === "expired" ? "behind" : "unknown";
    } catch {
        // allow(silent-catch): the skills are a turn's extra, never a reason to refuse it; it goes ahead as OpenCode has them
        return "unknown";
    }
};

export interface SkillTracker {
    // The server a turn in `directory` should run on, once that directory lists the skills on disk. `restartIfIdle`
    // restarts the server when nothing else holds it and answers undefined when something does.
    readonly sync: <S extends SkillServer>(server: S, directory: string, restartIfIdle: () => Promise<S> | undefined) => Promise<S>;
    // The server is gone, and every location with it.
    readonly forget: () => void;
}

/**
 * One shared server's skills, per directory. A directory's first turn has nothing to wait for (its location reads every
 * root as it starts), and neither has one whose roots are as it last ran with: both are a readdir and a stat per skill.
 * Otherwise the turn waits for OpenCode's watcher, which only reads, so turns running beside it are untouched. Should the
 * watcher never deliver, an idle server is restarted, so the turn starts a fresh location; a busy one is left as it is.
 * No roots, nothing is tracked.
 */
export const skillTracker = (roots: readonly string[] | undefined, timeoutMs: number = SKILL_SYNC_TIMEOUT_MS): SkillTracker => {
    const held = new Map<string, SkillListing>();
    return {
        sync: async (server, directory, restartIfIdle) => {
            if (roots === undefined) {
                return server;
            }
            const now = await readSkillListing(roots);
            const before = held.get(directory);
            let running = server;
            if (before !== undefined && skillsChanged(before, now)) {
                const sync = await awaitSkills(running, directory, await skillExpectation(before, now), timeoutMs);
                const restarted = sync === "behind" ? restartIfIdle() : undefined;
                running = restarted === undefined ? running : await restarted;
            }
            // Listed or not, the same listing is not waited on again here: a skill OpenCode will not take costs one wait.
            held.set(directory, now);
            return running;
        },
        forget: () => {
            held.clear();
        },
    };
};
