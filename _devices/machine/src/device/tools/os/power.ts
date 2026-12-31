import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { INTENTIC_OS_RELEASE_PATH } from "@intentic/sandbox-contract/schemas/intentic-os";
import {
    icOsPowerRestArgs,
    icOsPowerSetArgs,
    icOsPowerSleepArgs,
    icOsPowerStateArgs,
    icOsPowerWakeArgs,
    INTENTIC_OS_LONGEST_DARK_AFTER,
    INTENTIC_OS_SCREEN_STATE_FILE,
    type IntenticOsLidClosed,
    IntenticOsLidClosedSchema,
    type IntenticOsPowerState,
    IntenticOsPowerStateSchema,
    IntenticOsScreenStateSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-power";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { DesktopError } from "@intentic/desktop-automation";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { answerJson, answerOf, CHANGE_DEADLINE_MS, icOs, MANAGING, NO_SCREEN, OS_DEPS, type OsDeps, readOs, said, SEEING } from "./verb.js";

// THE SCREEN'S REST AND THE MACHINE'S SLEEP on Intentic OS (2026-12-27), beside its other settings (settings.ts). A dark or
// locked screen stops nothing; sleep stops everything, the agent that asked included. The PIN is the owner's alone: these
// tools say that the screen is locked and nothing about what opens it.

const powerState = async (scopes: DeviceScopes, deps: OsDeps): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsPowerStateArgs(), failed: "ic could not say how this device's screen and power are." },
            IntenticOsPowerStateSchema,
        ),
    );

const screenRest = async (screen: "dark" | "on", scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const dark = screen === "dark";
    const run = await icOs(deps, {
        args: dark ? icOsPowerRestArgs() : icOsPowerWakeArgs(),
        deadlineMs: CHANGE_DEADLINE_MS,
        failed: dark ? "This device's screen was not darkened." : "This device's screen was not lit.",
        refusal: NO_SCREEN,
    });
    return said(run, dark ? "The screen is dark." : "The screen is on.");
};

const sleep = async (scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = await icOs(deps, { args: icOsPowerSleepArgs(true), deadlineMs: CHANGE_DEADLINE_MS, failed: "This device was not told to sleep." });
    return said(run, "It sleeps once the sandboxes on it are quiet.");
};

const powerSet = async (
    darkAfterMinutes: number | "never" | undefined,
    whenLidClosed: IntenticOsLidClosed | undefined,
    scopes: DeviceScopes,
    deps: OsDeps,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    if (darkAfterMinutes === undefined && whenLidClosed === undefined) {
        throw new Error("Nothing was changed: give `darkAfterMinutes` or `whenLidClosed`.");
    }
    const args = icOsPowerSetArgs({
        ...(darkAfterMinutes === undefined ? {} : { darkAfterMinutes: darkAfterMinutes === "never" ? null : darkAfterMinutes }),
        ...(whenLidClosed === undefined ? {} : { whenLidClosed }),
    });
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: "When this device rests could not be changed." });
    return answerJson(answerOf(run.output, IntenticOsPowerStateSchema, args.join(" ")));
};

/** The screen as whoever may drive it finds it on Intentic OS: refused in words while it is locked, lit first while it is only
 *  dark. A picture of a dark screen cannot be taken, and one of a locked screen would show the lock and none of the desktop. */
export const reachScreen = async (deps: OsDeps = OS_DEPS): Promise<void> => {
    const read = async (): Promise<IntenticOsPowerState | undefined> => {
        const run = await deps.ic(icOsPowerStateArgs(), { deadlineMs: CHANGE_DEADLINE_MS });
        // where ic could not say, the screen is tried as it is, and fails in its own words
        return run.code === 0 ? answerOf(run.output, IntenticOsPowerStateSchema, icOsPowerStateArgs().join(" ")) : undefined;
    };
    const state = await read();
    if (state?.locked === true) {
        throw new DesktopError(
            "This device's screen is locked, so it cannot be seen or driven until its owner enters their PIN at it. No tool reads or enters that PIN, and typing it would not reach the lock. Everything else goes on: commands, files, the sandboxes, and their own desktops and browsers.",
        );
    }
    if (state?.screen === "dark") {
        await icOs(deps, { args: icOsPowerWakeArgs(), deadlineMs: CHANGE_DEADLINE_MS, failed: "This device's screen is dark and could not be lit." });
    }
};

/** Whether the screen is on and open, by the word its keeper leaves in the session's runtime folder. False where it says
 *  anything else, or nothing: `reachScreen` asks then. */
export const isLitAndOpen = async (runtimeDir: string | undefined): Promise<boolean> => {
    if (runtimeDir === undefined) {
        return false;
    }
    // no such file on an ic from before it, nor while no screen is kept
    const left = await readFile(join(runtimeDir, INTENTIC_OS_SCREEN_STATE_FILE), "utf8").catch(() => "");
    const state = parseJsonWith(left, IntenticOsScreenStateSchema);
    return state?.screen === "on" && !state.locked;
};

/** `reachScreen` on a machine that is Intentic OS, and nothing anywhere else, where the desktop says for itself. */
export const reachIntenticOsScreen = async (): Promise<void> => {
    if (existsSync(INTENTIC_OS_RELEASE_PATH) && !(await isLitAndOpen(process.env["XDG_RUNTIME_DIR"]))) {
        await reachScreen();
    }
};

export const powerTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_power_state",
        description: `Whether this device's screen is \`on\` or \`dark\` and \`locked\`, whether it runs on battery, when its screen goes dark by itself (\`darkAfterMinutes\`, null for never), what closing its lid does, and its sleep: whether it can, whether it was told to (\`sleeping\`, with what it waits for in \`holding\`) and when it would wake itself (\`nextWakeAt\`, ms since 1970). JSON from its \`ic os power state\`. A dark or locked screen stops nothing. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await powerState(scopes, deps)),
    }),
    deviceTool({
        name: "os_screen_rest",
        description: `Turn this device's screen \`dark\`, which also locks it where its owner has a PIN, or back \`on\`. Everything on it goes on either way, and a locked screen stays locked until its owner enters the PIN there. ${MANAGING}`,
        input: z.object({ screen: z.enum(["dark", "on"]) }),
        run: async ({ screen }, scopes) => textResult(await screenRest(screen, scopes, deps)),
    }),
    deviceTool({
        name: "os_sleep",
        description: `Put this device to sleep once the agents in its sandboxes are done, you among them. Asleep it does nothing: every sandbox and agent on it stops until someone comes to it, or until just before the next thing a sandbox on it has planned, when it wakes itself, works, and sleeps again. Only when the owner asked for it; os_screen_rest is what saves the screen. ${MANAGING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await sleep(scopes, deps)),
    }),
    deviceTool({
        name: "os_power_set",
        description: `Change when this device rests through its \`ic os power set\`, and answer with os_power_state's JSON as it is after. ${MANAGING}`,
        input: z.object({
            darkAfterMinutes: z
                .union([z.number().int().min(1).max(INTENTIC_OS_LONGEST_DARK_AFTER), z.literal("never")])
                .optional()
                .describe("Minutes with nobody at it until its screen goes dark, and locks where there is a PIN."),
            whenLidClosed: IntenticOsLidClosedSchema.optional().describe(
                "`rest` goes on working behind a dark screen; `sleep` puts the machine to sleep.",
            ),
        }),
        run: async ({ darkAfterMinutes, whenLidClosed }, scopes) => textResult(await powerSet(darkAfterMinutes, whenLidClosed, scopes, deps)),
    }),
];
