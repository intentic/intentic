import { githubRepoOf, isShaPinned, resolveSource } from "./source.js";

const SHA = "9f2c1ab0d4e5f60718293a4b5c6d7e8f90a1b2c3";
const REGISTRY = "https://github.com/intentic/registry";

// An unclonable source is a row we still show: undefined becomes "not installable", not a dropped entry.
it.each([
    ["./incidents", undefined, { url: REGISTRY, path: "incidents" }],
    ["incidents", "./plugins/", { url: REGISTRY, path: "plugins/incidents" }],
    [{ source: "github", repo: "acme/x", sha: SHA, ref: "main" }, undefined, { url: "https://github.com/acme/x.git", ref: SHA }],
    [{ source: "url", url: "https://gitlab.com/acme/x.git", ref: SHA }, undefined, { url: "https://gitlab.com/acme/x.git", ref: SHA }],
    [{ source: "git-subdir", url: "https://github.com/acme/t.git", path: "ext/a" }, undefined, { url: "https://github.com/acme/t.git", path: "ext/a" }],
    [{ source: "npm", package: "@acme/x" }, undefined, undefined],
    [{ source: "github" }, undefined, undefined],
    [null, undefined, undefined],
    [42, undefined, undefined],
])("resolves %j under %s", (source, root, install) => {
    expect(resolveSource(source, REGISTRY, root)).toEqual(install);
});

it.each([
    [SHA, true],
    [SHA.slice(0, 7), false],
    ["main", false],
    [SHA.toUpperCase(), false],
])("counts %s as pinned: %p", (ref, pinned) => {
    expect(isShaPinned({ url: "x", ref })).toBe(pinned);
});

it("names a GitHub repository, with or without .git, and nothing off GitHub", () => {
    expect(githubRepoOf({ url: "https://github.com/acme/incidents.git" })).toBe("acme/incidents");
    expect(githubRepoOf({ url: "https://github.com/acme/incidents" })).toBe("acme/incidents");
    expect(githubRepoOf({ url: "https://gitlab.com/acme/incidents.git" })).toBeUndefined();
});
