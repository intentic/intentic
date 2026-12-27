import { queueOnFile } from "@intentic/base/fs";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../composition.js";
import { customPathOf } from "./auto-drafts.js";
import { draftProblem, fileNamed } from "./environment.js";
import { type OverlayBlock, renderBlocks, splitBlocks } from "./overlay-blocks.js";

/* STEPS THAT JOIN THE CUSTOM SECTION BESIDE THE ONES THERE, already approved elsewhere by the same owner (a copy from
   another of their sandboxes, copies/kinds/environment-kind.ts). Written after what is here and changing none of it, which
   is also what lets them go into the running container without a restart (live/live-apply.ts). */

type StepsDeps = Pick<Services, "workspace" | "files">;

export interface StepsJoined {
    readonly added: readonly OverlayBlock[];
    // Tools this sandbox has steps of its own for, which stay as they are.
    readonly kept: readonly string[];
}

/** What of `incoming` the section lacks. Pure. */
export const stepsLacking = (custom: string, incoming: readonly OverlayBlock[]): StepsJoined => {
    const here = splitBlocks(custom);
    const [added, kept]: [OverlayBlock[], string[]] = [[], []];
    for (const block of incoming) {
        const all = [...here, ...added];
        if (all.some((each) => each.body.trim() === block.body.trim())) {
            continue;
        }
        // Steps nobody named, beside others nobody named, would read as those.
        const name = block.name === "" && here.length > 0 ? "copied" : block.name;
        if (all.some((each) => fileNamed(each.name) === fileNamed(name))) {
            kept.push(name);
            continue;
        }
        added.push({ name, body: block.body.trim() });
    }
    return { added, kept };
};

/** Why these steps cannot join, or undefined when they can: what a proposal of them would be refused for. */
export const stepsProblem = (steps: readonly OverlayBlock[]): string | undefined =>
    steps.map((block) => draftProblem(block.body)).find((problem) => problem !== undefined);

export const joinSteps = async (deps: StepsDeps, incoming: readonly OverlayBlock[]): Promise<void> => {
    const path = customPathOf(deps.workspace.root);
    await queueOnFile(path, async () => {
        const custom = ((await deps.files.read(path)) ?? "").trim();
        const { added } = stepsLacking(custom, incoming);
        if (added.length > 0) {
            await deps.files.write(path, `${[custom, renderBlocks(added)].filter((part) => part !== "").join("\n\n")}\n`);
        }
    });
};

export interface StepRef {
    readonly name: string;
    readonly hash: string;
}

export const stepRef = (block: OverlayBlock): StepRef => ({ name: block.name, hash: sha256Hex(block.body.trim()) });

/** Takes out the steps that joined, each only while it still reads as it did then. */
export const takeOutSteps = async (deps: StepsDeps, joined: readonly StepRef[]): Promise<void> => {
    const path = customPathOf(deps.workspace.root);
    await queueOnFile(path, async () => {
        const blocks = splitBlocks(((await deps.files.read(path)) ?? "").trim());
        const left = blocks.filter((block) => !joined.some((ref) => ref.name === block.name && ref.hash === stepRef(block).hash));
        if (left.length < blocks.length) {
            await deps.files.write(path, left.length === 0 ? "" : `${renderBlocks(left)}\n`);
        }
    });
};
