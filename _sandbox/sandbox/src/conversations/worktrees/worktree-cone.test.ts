import { coneFor, coneForScope, fencedComposition, scopedComposition } from "./worktree-cone.js";

// What a fenced or scoped conversation's checkout holds, as arithmetic. The worktree builder turns these answers into
// `git sparse-checkout set --cone`; this pins the answers.

test.each([
    ["no fence carries every repository", undefined, ["root", "api", "web"], ["root", "api", "web"]],
    // Left out rather than checked out empty: absent is the answer the agent can act on.
    ["a fence drops the repositories it never reaches", ["api/src"], ["root", "api", "web"], ["root", "api"]],
    ["root is carried whatever the fence: the others mount into it", ["docs"], ["root", "api"], ["root"]],
] as const)("composition: %s", (_, fence, repos, held) => {
    expect(fencedComposition(fence, repos)).toEqual([...held]);
});

test.each([
    ["no fence", undefined, "api", undefined],
    ["a fence holding the whole repository", ["api", "docs"], "api", undefined],
    ["a repository nested inside a held folder", ["api"], "api/nested", undefined],
    ["a fence inside the repository", ["api/src", "api/test", "web/app"], "api", ["src", "test"]],
    ["the root repository", ["docs", "support/tickets"], "root", ["docs", "support/tickets"]],
    // Kept rather than dropped: a fence of only absent folders would otherwise widen into no cone at all.
    ["a folder the repository does not have", ["api/absent"], "api", ["absent"]],
] as const)("cone: %s", (_, fence, repo, cone) => {
    expect(coneFor(fence, repo)).toEqual(cone === undefined ? undefined : [...cone]);
});

test("a child's scope narrows its fence, and a wider one never widens it", () => {
    expect(coneForScope(undefined, ["team/docs"], "team")).toEqual(["docs"]);
    expect(coneForScope(["team"], ["team/docs"], "root")).toEqual(["team/docs"]);
    expect(coneForScope(["team/docs"], ["team"], "root")).toEqual(["team/docs"]);
    expect(coneForScope(undefined, ["team"], "team/app")).toBeUndefined();
    expect(scopedComposition(undefined, ["team/docs"], ["root", "team", "other"])).toEqual(["root", "team"]);
    expect(scopedComposition(undefined, ["team"], ["root", "team", "team/app"])).toEqual(["root", "team", "team/app"]);
});
