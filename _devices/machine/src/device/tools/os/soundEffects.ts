import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    icOsSoundEffectsArgs,
    icOsSoundSetEffectsArgs,
    type IntenticOsSoundEffectsChange,
    IntenticOsSoundEffectsSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertScope } from "../../policy.js";
import { answerJson, answerOf, CHANGE_DEADLINE_MS, icOs, MANAGING, type OsDeps, readOs, SEEING } from "./verb.js";

// WHAT IS DONE TO THE SOUND BEFORE IT PLAYS, on a machine with Intentic OS (2026-12-31), beside its other settings
// (settings.ts).

const effectsStatus = async (scopes: DeviceScopes, deps: OsDeps): Promise<string> =>
    answerJson(
        await readOs(
            scopes,
            deps,
            { args: icOsSoundEffectsArgs(), failed: "ic could not say what is done to this device's sound." },
            IntenticOsSoundEffectsSchema,
        ),
    );

const effectsSet = async (change: IntenticOsSoundEffectsChange, scopes: DeviceScopes, deps: OsDeps): Promise<string> => {
    assertScope(scopes, "sandboxes");
    if (Object.values(change).every((value) => value === undefined)) {
        throw new Error("Nothing was changed: give at least one of the effects.");
    }
    const args = icOsSoundSetEffectsArgs(change);
    const run = await icOs(deps, { args, deadlineMs: CHANGE_DEADLINE_MS, failed: "What is done to this device's sound could not be changed." });
    return answerJson(answerOf(run.output, IntenticOsSoundEffectsSchema, args.join(" ")));
};

export const soundEffectsTools = (deps: OsDeps): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "os_sound_effects",
        description: `What is done to this device's sound before it plays, as JSON from its \`ic os sound effects\`, each on or off: \`fuller\` (its own speakers play low notes by their overtones), \`even\` (quiet speech and loud scenes closer together, on every output) and \`surround\` (all of a film's or a game's channels: around the head on headphones, over HDMI to a TV or receiver that takes them). With all of them off, the sound plays as it was sent. Changes nothing. ${SEEING}`,
        input: z.object({}),
        run: async (_args, scopes) => textResult(await effectsStatus(scopes, deps)),
    }),
    deviceTool({
        name: "os_sound_effects_set",
        description: `Turn what is done to this device's sound on or off through its \`ic os sound set-effects\`, heard at once and kept, and answer with os_sound_effects's JSON as it is after. ${MANAGING}`,
        input: z.object({
            fuller: z.boolean().optional().describe("Bass its own speakers cannot play, hinted at by its overtones."),
            even: z.boolean().optional().describe("One loudness for quiet and loud."),
            surround: z.boolean().optional().describe("Surround on headphones and over HDMI."),
        }),
        run: async (change, scopes) => textResult(await effectsSet(change, scopes, deps)),
    }),
];
