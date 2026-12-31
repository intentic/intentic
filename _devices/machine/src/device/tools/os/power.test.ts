import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { IcRun } from "../ic-run.js";
import { fakeDesktop, fakeIndicatorDeps, grantWith, saidBy, UNSHRUNK } from "../../device-testing.js";
import { createIndicator } from "../../indicator.js";
import { deviceScreen } from "../device.js";
import { powerTools, reachScreen } from "./power.js";
import type { OsDeps } from "./verb.js";

// What this side decides about the screen's rest: which verb each tool is, and what an agent that would see or drive the
// screen is told while it is dark or locked. ic is a fake that remembers what it was asked.

// SAFETY: the golden is this repository's own file, and a state it lacked would fail every case below.
const [LIT] = (
    JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/intentic-os.json"), "utf8")) as { powerState: object[] }
).powerState;

const icWith = (state: object, over: Partial<IcRun> = {}): { readonly deps: OsDeps; readonly asked: string[] } => {
    const asked: string[] = [];
    return {
        asked,
        deps: {
            ic: async (args) => {
                asked.push(args.slice(2).join(" "));
                return { code: 0, output: args.includes("--json") ? JSON.stringify({ ...LIT, ...state }) : "ok", ...over };
            },
        },
    };
};

const screenOver = (ic: OsDeps, desktop = fakeDesktop(UNSHRUNK)) => ({
    desktop,
    tools: deviceScreen(
        () => desktop.desktop,
        () => createIndicator(fakeIndicatorDeps().deps),
        async () => await reachScreen(ic),
    ),
});

test("a locked screen is neither seen nor driven, and the refusal says so before the desktop is touched", async () => {
    const ic = icWith({ screen: "dark", locked: true });
    const { desktop, tools } = screenOver(ic.deps);
    const grant = grantWith("agent");
    await expect(tools.screenshot.run({}, grant)).rejects.toThrow(/screen is locked.*its owner enters their PIN/);
    const at: [number, number] = [1, 1];
    for (const input of [
        { action: "type" as const, text: "4711" },
        { action: "key" as const, text: "Return" },
        { action: "left_click" as const, coordinate: at },
    ]) {
        await expect(tools.pointer.run(input, grant)).rejects.toThrow(/screen is locked/);
    }
    expect(desktop.calls).toEqual([]);
    expect(ic.asked).not.toContain("wake");
});

test("a dark screen that is not locked is lit before it is looked at, and a lit one is left alone", async () => {
    const dark = icWith({ screen: "dark", locked: false });
    await screenOver(dark.deps).tools.screenshot.run({}, grantWith("agent"));
    expect(dark.asked).toEqual(["state --json", "wake"]);
    const lit = icWith({ screen: "on", locked: false });
    await screenOver(lit.deps).tools.screenshot.run({}, grantWith("agent"));
    expect(lit.asked).toEqual(["state --json"]);
});

test("where ic cannot say how the screen is, it is tried", async () => {
    const ic = icWith({}, { code: 1, output: "error: the session did not answer" });
    expect(
        saidBy(await screenOver(ic.deps).tools.pointer.run({ action: "left_click", coordinate: [4, 5] }, grantWith("agent", { screen: "off" }))),
    ).toStartWith("left click at (4, 5).");
});

// What the keeper of the screen wrote on a laptop, and each word of it that has to be asked about.
test("each tool is its verb, and an agent's sleep waits for the agents", async () => {
    const ic = icWith({});
    const tools = new Map(powerTools(ic.deps).map((tool) => [tool.name, tool]));
    for (const [name, args] of [
        ["os_power_state", {}],
        ["os_screen_rest", { screen: "dark" }],
        ["os_screen_rest", { screen: "on" }],
        ["os_sleep", {}],
        ["os_power_set", { darkAfterMinutes: "never", whenLidClosed: "sleep" }],
    ] as const) {
        await tools.get(name)?.call(args, grantWith("agent"));
    }
    expect(ic.asked).toEqual(["state --json", "rest", "wake", "sleep --when-quiet", "set --dark-after never --lid-closed sleep --json"]);
    await expect(tools.get("os_power_set")?.call({}, grantWith("agent"))).rejects.toThrow(/^Nothing was changed/);
});
