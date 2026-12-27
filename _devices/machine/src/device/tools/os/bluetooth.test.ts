import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { grantWith } from "../../device-testing.js";
import type { IcRun } from "../ic-run.js";
import { pair } from "./bluetooth.js";
import type { OsDeps } from "./verb.js";

// Pairing alone is more than one verb and its answer (settings.test.ts holds the rest): the code has to reach the person while
// ic still waits for them.

const KEYBOARD = "AC:DE:48:00:11:23";
const scopes = grantWith(["sandboxes"]);
// SAFETY: the golden is this repository's own file; the assertions below fail on any answer it lacks.
const GOLDEN = JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/intentic-os.json"), "utf8")) as Record<
    string,
    object[]
>;
const [typing, comparing, device] = (GOLDEN["bluetoothPairing"] ?? []).map((line) => JSON.stringify(line));

const pairing = (lines: readonly (string | undefined)[], ended: Promise<IcRun>): { readonly deps: OsDeps; readonly inputs: unknown[] } => {
    const inputs: unknown[] = [];
    return {
        inputs,
        deps: {
            ic: async (_args, { input, onLine }) => {
                inputs.push(input);
                for (const line of lines) {
                    onLine?.(line ?? "");
                }
                return await ended;
            },
        },
    };
};

test("the code to type is answered while ic still waits for the person, and a pairing that fails after that is no crash", async () => {
    const later = Promise.withResolvers<IcRun>();
    const ic = pairing(["pairing with Keychron K3…", typing], later.promise);
    expect(await pair(KEYBOARD, scopes, ic.deps)).toContain("type 042917 on AC:DE:48:00:11:23");
    later.resolve({ code: 1, output: "error: nobody typed the code in time." });
    await later.promise;
    // Nobody is there to compare a code, and ic is told so.
    expect(ic.inputs).toEqual([""]);
});

test("a device that asks for nothing answers once it is paired, and one that shows a code fails in ic's words", async () => {
    const paired = pairing([device], Promise.resolve({ code: 0, output: `${device}\nKeychron K3 is paired and connected.` }));
    expect(await pair(KEYBOARD, scopes, paired.deps)).toStartWith("Keychron K3 is paired and connected.");
    const shown = "error: Keychron K3 shows a code that a person has to compare: pair it in System settings.";
    const refused = pairing([comparing], Promise.resolve({ code: 1, output: `${comparing}\n${shown}` }));
    await expect(pair(KEYBOARD, scopes, refused.deps)).rejects.toThrow(shown);
});
