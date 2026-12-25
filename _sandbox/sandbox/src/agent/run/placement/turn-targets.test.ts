import { conversationEntry, isolatedAgent } from "../../../conversations/registry/agents-store.testing.js";
import type { PersistedAgent } from "../../../conversations/registry/agents-store.js";
import { namedRepos, usualRepos } from "./turn-targets.js";

const LIVE = ["intentic", "notes", "projects/site", "video"];
const named = (prompt: string, more: Partial<Parameters<typeof namedRepos>[0]> = {}): string[] => namedRepos({ prompt, ...more }, "/work", LIVE);

test.each([
    ["Fix the flicker in intentic/_editor/web/src/tabs.ts", ["intentic"]],
    ["compare /work/notes/a.md with ./projects/site/index.html.", ["notes", "projects/site"]],
    ["Bump `video` and rerun @intentic/base's tests", ["intentic", "video"]],
    ["The Intentic editor is slow", ["intentic"]],
    ["see https://app.intentic.dev and github.com/x/notes, or the my-video and video-old folders", []],
    ["intentics are not footnotes", []],
])("a message names the repositories its paths and words do: %s", (prompt, repos) => {
    expect(named(prompt)).toEqual(repos);
});

test("a mention, the open file, the start folder and the branch a conversation starts from name one too", () => {
    expect(named("fix this", { mentions: ["notes/a.md"] })).toEqual(["notes"]);
    expect(named("fix this", { editorContext: { file: "video/cut.ts" } })).toEqual(["video"]);
    expect(named("fix this", { startIn: "projects/site" })).toEqual(["projects/site"]);
    expect(named("fix this", { fromBranch: { repo: "notes", branch: "draft" } })).toEqual(["notes"]);
});

const agentsOf = (entries: readonly PersistedAgent[]) => ({ ids: () => entries.map(({ id }) => id), entry: (id: string) => entries.find((entry) => entry.id === id) });
const landed = (id: string, landings: Readonly<Record<string, number | undefined>>): PersistedAgent =>
    isolatedAgent(Object.entries(landings).map(([repo, landedAt]) => ({ repo, base: "b", ...(landedAt === undefined ? {} : { landedAt }) })), { id });

test("a conversation that names nothing opens where a quarter of the last twenty landings went, and nowhere on none", () => {
    expect(usualRepos(agentsOf([]), LIVE)).toBeUndefined();
    // A main-tree conversation and one that landed nothing say nothing.
    expect(usualRepos(agentsOf([conversationEntry({ id: "main" }), landed("idle", { root: undefined, video: undefined })]), LIVE)).toBeUndefined();
    const recent = Array.from({ length: 20 }, (_, index) => landed(`r${index}`, { root: 100 + index, intentic: index < 15 ? 100 + index : undefined, notes: index < 5 ? 100 : undefined, video: index < 4 ? 100 : undefined }));
    // Older than the last twenty, however many: what work here used to be.
    const old = Array.from({ length: 40 }, (_, index) => landed(`o${index}`, { video: index }));
    expect(usualRepos(agentsOf([...old, ...recent]), LIVE)).toEqual(["intentic", "notes"]);
    // Work that only ever lands in the root opens on the root.
    expect(usualRepos(agentsOf([landed("a", { root: 1 })]), LIVE)).toEqual([]);
});
