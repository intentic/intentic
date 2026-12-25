import { globToRegExp } from "./glob.js";

// The matching is the contract's (search-globs.ts); here, how a search box's pattern is read before it, as rg's -g does.
test.each([
    // Without a slash, a name at any depth.
    ["*.{ts,py}", "src/deep/app.py", true],
    ["*.ts", "src/a.tsx", false],
    // With one, from the root.
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/deep/a.ts", false],
    ["./src/*.ts", "src/a.ts", true],
    // A trailing slash is the directory and everything under it.
    ["docs/", "docs/deep/guide.md", true],
    ["docs/", "docset/guide.md", false],
    // A globstar spans whole directories, or none, never half a name.
    ["**/api/**", "_apps/api/src/app.ts", true],
    ["**/api/**", "_apps/napi/src/app.ts", false],
    ["**/api", "api", true],
    ["a[!t].md", "docs/at.md", false],
])("%s on %s: %p", (glob, path, matches) => {
    expect(globToRegExp(glob).test(path)).toBe(matches);
});
