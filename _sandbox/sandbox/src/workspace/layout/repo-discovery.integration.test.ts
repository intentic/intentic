import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../disk-tree.testing.js";
import { discoverRepos, isValidRepoId, isValidRepoName } from "./repo-discovery.js";

test("a repo is any folder owning a .git down to the depth cap, and never one nested, hidden, reserved, linked or on the shelf", async () => {
    const root = await diskTree({
        // The workspace root's own .git (the shadow root repo) is not a workspace repo.
        ".git/": "",
        "intent/.git/": "",
        // A daemon-created repo keeps a .git pointer FILE (--separate-git-dir): it counts too.
        "shop/.git": "gitdir: /history/gits/shop\n",
        "clients/foo/.git/": "",
        "a/b/c/d/.git/": "",
        // Past the cap, inside another repo, and everything that is never a repo of the workspace.
        "a/b/c/e/f/.git/": "",
        "shop/vendor/lib/.git/": "",
        [`${STATE_DIR}/local/cache/.git/`]: "",
        "node_modules/dep/.git/": "",
        "root/.git/": "",
        "refs/react/.git/": "",
        linked: { link: "shop" },
    });
    expect(await discoverRepos(root)).toEqual(["a/b/c/d", "clients/foo", "intent", "shop"]);
});

test("a new repo's name is one safe segment that nothing reserves", () => {
    expect(["shop", "my.repo_2"].filter(isValidRepoName)).toEqual(["shop", "my.repo_2"]);
    expect(["intent", "desired-state", "app", "root", "refs", "../evil", ".hidden", "a/b"].filter(isValidRepoName)).toEqual([]);
});

// A wire id names only what discovery could return: `refs` is the shelf when it comes first, a folder anywhere else.
test("a repo id is a path discovery could return", () => {
    const valid = ["intent", "clients/foo", "clients/refs"];
    expect([...valid, "root", "refs", "refs/react", "a/../b", "/abs", "a/b/c/d/e"].filter(isValidRepoId)).toEqual(valid);
});
