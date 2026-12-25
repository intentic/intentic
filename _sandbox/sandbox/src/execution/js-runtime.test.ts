import { tmpdir } from "node:os";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { capRole, turnRole } from "../roles/roles.js";
import { jsExecutionPlanOf, nodeArgs, RECORD_READ_ROOTS } from "./js-runtime.js";

/* The PURE half of the backend: the plan a card's access yields (every ceiling combination is a table row) and the argv a
   plan means. The ceiling and the folders are what an access profile listing the card holds it to. */

const roleWith = (ceiling: ToolCeiling, roleFence?: Fence) =>
    capRole(
        turnRole({
            roles: [{ id: "card", capabilities: [] }],
            actsAs: "card",
            unattended: false,
            roleFence,
        }),
        ceiling,
    );

const TREE = { root: "/work", cwd: "/work/app" };
const ENV = { GITHUB_TOKEN_GITHUB: "t" };

test.each<[string, ToolCeiling, Fence | undefined, readonly string[], readonly string[], boolean]>([
    ["full powers: the whole tree, tmp and the daemon's records, spawning allowed", {}, undefined, ["/work", tmpdir(), ...RECORD_READ_ROOTS], ["/work"], true],
    ["files read: no writes", { files: "read" }, undefined, ["/work", tmpdir(), ...RECORD_READ_ROOTS], [], true],
    ["files none: no filesystem at all", { files: "none" }, undefined, [], [], true],
    // Code without bash cannot become bash, nor read the records only a shell could.
    ["no shell: no spawning, no records", { shell: false }, undefined, ["/work", tmpdir()], ["/work"], false],
    // Resolved against the turn's root, one that escapes it dropped; a fenced card gains no reach into the records.
    [
        "folders: they become the roots",
        {},
        ["app", "../outside", "libs/shared"],
        ["/work/app", "/work/libs/shared", tmpdir()],
        ["/work/app", "/work/libs/shared"],
        true,
    ],
    // A fence that resolved to nothing stays empty: never the workspace root instead.
    ["folders outside this tree: nothing of the workspace", {}, ["../outside"], [tmpdir()], [], true],
])("the plan a card's access yields: %s", (_what, ceiling, fence, readRoots, writeRoots, allowSpawn) => {
    expect(jsExecutionPlanOf(roleWith(ceiling, fence), TREE, ENV)).toEqual({ cwd: "/work/app", root: "/work", env: ENV, readRoots, writeRoots, allowSpawn });
});

test("the code shelf off means no plan at all, and so does a card that is not there", () => {
    expect(jsExecutionPlanOf(roleWith({ code: false }), TREE, ENV)).toBeUndefined();
    expect(jsExecutionPlanOf(turnRole({ roles: [], actsAs: "gone", unattended: false }), TREE, ENV)).toBeUndefined();
});

test("the records a script may read never include a folder of credentials", () => {
    expect(RECORD_READ_ROOTS.filter((root) => /\/(agent-auth|translator)$/.test(root))).toEqual([]);
});

test("the argv is exactly the plan: one permission flag per grant, stdin as the module", () => {
    expect(nodeArgs({ readRoots: ["/a", "/b"], writeRoots: ["/a"], allowSpawn: true })).toEqual([
        "--permission",
        "--allow-fs-read=/a",
        "--allow-fs-read=/b",
        "--allow-fs-write=/a",
        "--allow-child-process",
        "--disable-warning=SecurityWarning",
        "--input-type=module",
        "-",
    ]);
});
