import type { Services } from "../../composition.js";
import { unstubbed } from "@intentic/testing";
import { diskTree } from "../disk-tree.testing.js";
import { workspacePaths } from "../workspace.js";
import { syncAdvisory, syncWorkspaceRepos } from "./sync-repos.js";

// `git -C <missing> remote` throws, so syncing a role repo that was never scaffolded once told a neutral sandbox that its
// sync had failed.
test("only the repos that exist are synced, so a workspace without the role repos reports no failure", async () => {
    const synced: string[] = [];
    const run = async (root: string) => {
        const git = unstubbed<Services["git"]>("git", {
            sync: async (dir) => {
                synced.push(dir);
                return { status: "current" as const };
            },
        });
        return syncWorkspaceRepos(unstubbed<Services>("services", { workspace: workspacePaths(root), git }), 0);
    };
    const root = await diskTree({ "app/.git/": "", "notes/": "" });
    expect((await run(root)).map(({ repo }) => repo)).toEqual(["app"]);
    const neutral = await run(await diskTree({}));
    expect([neutral, syncAdvisory(neutral)]).toEqual([[], undefined]);
    expect(synced).toEqual([`${root}/app`]);
});
