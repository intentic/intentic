import type { DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SecondStep } from "@intentic/sandbox-contract/schemas/second-host";
import { assertScope } from "../../policy.js";
import type { LineSink } from "../ic-run.js";
import { icFlow } from "../sandboxes.js";

/* NAMING THIS COMPUTER, OR ANOTHER, TO TAKE A SANDBOX OVER (2026-12-31; contract schemas/second-host.ts). Each step is one
short `ic sandbox second` run, whose last line is the answer the daemon reads. What the first computer sealed for the
second reaches ic on its stdin, never its argv. Behind the "Manage sandboxes" switch: the step that opens it lets this
computer run the sandbox one day. */

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

interface SecondRun {
    readonly args: readonly string[];
    readonly input?: string;
}

// The ic run of each step, or why it cannot run as sent. Pure.
export const secondRun = (slug: string, { step, peer, sealed, place }: SecondStep): SecondRun | string => {
    if (!SLUG.test(slug)) {
        return `"${slug}" is not a sandbox name.`;
    }
    switch (step) {
        case "key":
            return { args: ["sandbox", "second", "key", slug, "--json"] };
        case "give":
            // One word: a key may begin with "-", which ic would read as another flag.
            return peer === undefined ? "this step carries the other computer's key." : { args: ["sandbox", "second", "give", slug, `--peer=${peer}`, "--json"] };
        case "take":
            return sealed === undefined
                ? "this step carries what the other computer sealed."
                : { args: ["sandbox", "second", "take", slug, "--sealed", "-", ...(place === undefined ? [] : [`--place=${place}`]), "--json"], input: sealed };
    }
};

// What ic said last, its answer or the reason it stopped. Pure.
const lastSaid = (output: string): string | undefined =>
    output
        .split(/\r?\n/)
        .findLast((line) => line.trim() !== "")
        ?.trim();

export const secondStep = async (slug: string, second: DeviceSandboxFlow["second"], scopes: DeviceScopes, onLine: LineSink): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const run = second === undefined ? "it carries no step." : secondRun(slug, second);
    if (typeof run === "string") {
        throw new Error(`Nothing was changed: ${run}`);
    }
    const { code, output } = await icFlow(slug, run.args, onLine, { moves: false, input: run.input });
    const said = lastSaid(output);
    if (code !== 0 || said === undefined) {
        throw new Error(said ?? "ic said nothing.");
    }
    return said;
};
