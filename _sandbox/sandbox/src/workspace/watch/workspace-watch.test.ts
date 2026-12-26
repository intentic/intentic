import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import {
    announceUnwatchedWrite,
    createPathBatcher,
    DEBOUNCE_MS,
    isWatchIgnored,
    MAX_PATHS,
    subscribeUnwatchedWrites,
    subscribeWorkspaceChanges,
    watchIgnorePattern,
} from "./workspace-watch.js";

afterEach(() => jest.useRealTimers());

const batcher = () => {
    jest.useFakeTimers();
    const batches: string[][] = [];
    const paths = createPathBatcher((batch) => batches.push(batch));
    return { batches, add: (path: string) => paths.add(path) };
};

test("a burst is one batch, each path once, a window after its first change however many follow", () => {
    const { batches, add } = batcher();
    add("a.txt");
    jest.advanceTimersByTime(DEBOUNCE_MS - 1);
    // A late path joins without pushing the deadline out, bounding latency instead of starving the browser.
    add("b.txt");
    add("a.txt");
    expect(batches).toEqual([]);
    jest.advanceTimersByTime(1);
    add("c.txt");
    jest.advanceTimersByTime(DEBOUNCE_MS);
    expect(batches).toEqual([["a.txt", "b.txt"], ["c.txt"]]);
});

test.each([
    [MAX_PATHS, MAX_PATHS],
    // A branch switch or codegen run isn't worth a frame naming every file it touched: empty says refetch the tree.
    [MAX_PATHS + 1, 0],
])("a burst of %p paths is announced by %p names", (touched, named) => {
    const { batches, add } = batcher();
    for (let index = 0; index < touched; index += 1) {
        add(`file-${index}.txt`);
    }
    jest.advanceTimersByTime(DEBOUNCE_MS);
    expect(batches.map((batch) => batch.length)).toEqual([named]);
});

test.each([
    ["app/src/main.ts", false],
    ["app/node_modules/dep/index.js", true],
    ["app/.git/config", true],
    ["app/dist/bundle.js", true],
    // No security floor: a secret file pushes a refresh like any other file.
    ["app/.env", false],
    // Agent worktrees are full checkouts an agent edits at speed; the config beside them is not.
    ["app/.claude/worktrees/fix/src/main.ts", true],
    ["app/.claude/settings.json", false],
    // Only the root-level refs/ shelf.
    ["refs/react/index.js", true],
    ["app/refs/notes.md", false],
    // Daemon state that churns constantly would feed back as noise.
    [`${STATE_DIR}/local/browser/reddit/Default/Cookies`, true],
    [`${STATE_DIR}/local/cache/code-counts.db-wal`, true],
    [`${STATE_DIR}/records/sessions/claude/projects/-work/session.jsonl`, true],
    [`${STATE_DIR}/secrets/auth/codex/default/auth.json`, true],
    [`${STATE_DIR}/local/runtime/extensions/whatsapp/gateway.url`, true],
    // The manifests next to them still push: that's how another member's write reaches this browser.
    [`${STATE_DIR}/config/capabilities.json`, false],
    [`${STATE_DIR}/records/approvals/wake-1.json`, false],
])("a change to %s is skipped: %p", (path, skipped) => {
    // A root whose own name looks like a junk folder changes nothing: the rules read paths from it.
    expect([WORKSPACE_ROOT, "/srv/dist/work"].map((root) => isWatchIgnored(root, `${root}/${path}`))).toEqual([skipped, skipped]);
    // The pattern the native watcher prunes by says the same.
    expect(watchIgnorePattern().test(path)).toBe(skipped);
});

test("the native watcher prunes at a skipped folder itself, and never at a name that only contains one", () => {
    const pruned = watchIgnorePattern();
    expect(["dist", "app/node_modules", "refs", "app/.claude/worktrees", `${STATE_DIR}/local/cache`].filter((path) => !pruned.test(path))).toEqual([]);
    expect(["app/dist-tools", "app/redist", "app/refs", "refs.md", "app/.gitignore", ".claude", `${STATE_DIR}/local`].filter((path) => pruned.test(path))).toEqual([]);
});

test("a build's write under a pruned dir reaches browsers only by being announced, and no watcher subscriber", () => {
    let announced = 0;
    const watched: string[][] = [];
    const stopAnnounced = subscribeUnwatchedWrites(() => (announced += 1));
    const stopWatched = subscribeWorkspaceChanges((paths) => watched.push(paths));
    announceUnwatchedWrite();
    stopAnnounced();
    stopWatched();
    announceUnwatchedWrite();
    expect(announced).toBe(1);
    // The reconciler reads an unnamed batch as "a manifest may have moved", which a finished check is not.
    expect(watched).toEqual([]);
});
