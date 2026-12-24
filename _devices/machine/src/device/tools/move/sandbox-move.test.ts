import type { DeviceSandboxMove } from "@intentic/sandbox-contract/schemas/devices";
import { icMoveArgs, moveSandbox } from "./sandbox-move.js";
import { grantWith } from "../../device-testing.js";

// The argv each move step runs is the whole interface to ic (its sandbox/device_move), so it is pinned here; the
// refusals below all come before anything on the machine is read, so none of them needs an ic or a docker.

const id = "0123456789abcdef";
const SLUG = "sandbox-850b3ad46a90";

test.each<[Parameters<typeof icMoveArgs>[0], Omit<DeviceSandboxMove, "id">, readonly string[]]>([
    // A plan never waits for anything.
    ["move-out", { stage: "plan", whenIdle: true }, ["--plan-only"]],
    [
        "move-out",
        { stage: "send", peer: "a2V5", connect: ["192.168.1.40:41234", "10.0.0.2:41234"], listen: true, whenIdle: true },
        ["--peer=a2V5", "--connect", "192.168.1.40:41234", "--connect", "10.0.0.2:41234", "--listen", "--when-idle"],
    ],
    // One word: a key that begins with a dash is the key, not another flag.
    ["move-out", { stage: "send", peer: "-a2V5", whenIdle: false }, ["--peer=-a2V5"]],
    ["move-in", { peer: "-a2V5" }, ["--peer=-a2V5"]],
    // The plan rides stdin: a command line is readable by anyone on the machine.
    ["move-prepare", { plan: { v: 1, slug: SLUG, bytes: 5 }, manager: "compose" }, ["--plan", "-", "--manager", "compose"]],
])("%s of %j", (op, move, flags) => {
    expect(icMoveArgs(op, SLUG, { id, ...move })).toEqual(["sandbox", op === "move-out" ? "move-out" : "move-in", SLUG, "--move", id, ...flags]);
});

test("a step is refused before ic runs with the switch off, without its move, or missing what that step needs", async () => {
    const run = async (op: Parameters<typeof icMoveArgs>[0], move: DeviceSandboxMove | undefined, slug = SLUG, scopes = grantWith(["sandboxes"])): Promise<string> =>
        await moveSandbox(op, { slug, move }, scopes, () => {});
    await expect(run("move-out", { id, stage: "plan" }, SLUG, grantWith())).rejects.toThrow("Manage sandboxes on this device");
    await expect(run("move-in", undefined)).rejects.toThrow("only the daemon running that move sends it");
    await expect(run("move-in", { id })).rejects.toThrow("carries the sender's public key");
    await expect(run("move-prepare", { id })).rejects.toThrow("carries the source's plan");
    await expect(run("move-out", { id, stage: "send" })).rejects.toThrow("a send with the target's public key");
    await expect(run("move-out", { id, stage: "plan" }, "../x")).rejects.toThrow("is not a sandbox name");
});
