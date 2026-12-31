import { rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import type { RunnerNixOutcome } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { joinSteps, stepRef, stepsLacking, stepsProblem, takeOutSteps } from "../../environment/added-steps.js";
import { createNixCatchUp, type NixDeclarationSent } from "../../environment/nix/nix-catch-up.js";
import { type NixDeclarationFile, nixDeclarationRefusal, readNixDeclaration } from "../../environment/nix/nix-declaration.js";
import { declaredNixPackages, NO_NIX_PACKAGES, withNixPackages } from "../../environment/nix/nix-profile.js";
import { composeEnvironment, customPath, overlayWaiting } from "../../environment/overlay.js";
import { type OverlayBlock, splitBlocks, uniqueBlocks } from "../../environment/overlay-blocks.js";
import { applyWithoutRestart } from "../../needs/rebuild-unasked.js";
import { opt } from "../../opt.js";
import { committingConfigWrites } from "../../seams/config-commits/config-write-commits.js";
import { statePath } from "../../state-paths.js";
import type { CopyKind, Placing } from "../kind.js";
import { keptAs } from "./kept.js";

/* THE TOOLS THIS SANDBOX WAS GIVEN, one item: the image steps its owner approved, and the packages of its Nix profile.
   It is added to what the other sandbox has, tool by tool, never put over it: steps of its own for the same tool stay, and
   so does a Nix expression someone wrote there. The owner's press is the yes, so the steps land approved. Left out: what
   connections and extensions add to the image, which comes with them; the base image, since each sandbox follows its own
   release; steps still waiting for a yes, and tools an agent installed for the day. */

const ID = "environment:tools";
const PACKAGES = "packages.nix";
const LOCK = "flake.lock";
const NIX_ATTR = /^[A-Za-z_][A-Za-z0-9_'-]*(?:\.[A-Za-z_][A-Za-z0-9_'-]*)*$/;

const StepSchema = z.object({ name: z.string().max(200), body: z.string().min(1) });
const NixSchema = z.array(z.object({ path: z.string().min(1).max(500), bytesBase64: z.string() }));
const DocumentSchema = z.object({ steps: z.array(StepSchema), nix: NixSchema.optional() });
const BeforeSchema = z.object({ custom: z.string(), nix: NixSchema.optional() });
const UndoSchema = z.object({
    kept: z.string(),
    steps: z.array(z.object({ name: z.string(), hash: z.string() })),
    packages: z.array(z.string()),
    // The files of a declaration put where none asked for anything, by the hash they arrived with.
    files: z.array(z.object({ path: z.string(), hash: z.string() })).optional(),
});

export interface EnvironmentSeams {
    readonly nix: (sent: NixDeclarationSent) => Promise<RunnerNixOutcome>;
    readonly applyLive: (hash: string, signal: AbortSignal) => Promise<void>;
}

const textOf = (files: readonly NixDeclarationFile[] | undefined): string =>
    Buffer.from(files?.find((file) => file.path === PACKAGES)?.bytesBase64 ?? "", "base64").toString("utf8");

const withText = (files: readonly NixDeclarationFile[], text: string): NixDeclarationFile[] =>
    files.map((file) => (file.path === PACKAGES ? { ...file, bytesBase64: Buffer.from(text).toString("base64") } : file));

// What a declaration asks for beyond its list of packages: an expression of someone's own, comments aside.
const ownNix = (text: string): string => {
    const lines = (withNixPackages(text, []) ?? text).split("\n").map((line) => line.replace(/#.*$/u, "").trim());
    const rest = lines.filter((line) => line !== "").join("\n");
    return ["", "{ pkgs }:\nwith pkgs; [\n]"].includes(rest) ? "" : rest;
};

interface NixAsked {
    readonly packages: readonly string[];
    readonly own: string;
}
const askedOf = (files: readonly NixDeclarationFile[] | undefined): NixAsked => {
    const text = textOf(files);
    return { packages: declaredNixPackages(text), own: ownNix(text) };
};
const asksNothing = ({ packages, own }: NixAsked): boolean => packages.length === 0 && own === "";

const SHOWN = 4;
const named = (names: readonly string[]): string => {
    const [shown, more] = [names.slice(0, SHOWN).map((name) => name.slice(0, 40)), names.length - SHOWN];
    return more > 0 ? `${shown.join(", ")} and ${String(more)} more` : shown.join(", ");
};

export const environmentKind = (services: Services, seams: Partial<EnvironmentSeams> = {}): CopyKind => {
    const { root } = services.workspace;
    const nix = seams.nix ?? createNixCatchUp({ workspaceRoot: root });
    const applyLive = seams.applyLive ?? (async (hash: string, signal: AbortSignal) => await applyWithoutRestart(services, hash, signal));
    const kept = keptAs(services, BeforeSchema);
    const custom = async (): Promise<string> => ((await services.files.read(customPath(services))) ?? "").trim();
    const stepsHere = async (): Promise<OverlayBlock[]> => uniqueBlocks(splitBlocks(await custom()));
    // A folder too large to be a declaration is not one, and the image steps still go.
    const nixHere = async (): Promise<NixDeclarationFile[] | undefined> => await readNixDeclaration(root).catch(() => undefined);
    const nixDir = statePath(root, ".intentic/config/nix/");

    const removeNix = async (files: readonly { readonly path: string }[]): Promise<void> =>
        void (await Promise.all(files.map(async ({ path }) => await rm(join(nixDir, path), { force: true }))));

    // Puts a declaration down and starts its build, which goes on by itself. Without room for it nothing stays changed.
    const declare = async (
        files: readonly NixDeclarationFile[],
        was: readonly NixDeclarationFile[] | undefined,
        say: Placing["say"],
    ): Promise<void> => {
        const outcome = await nix({ files });
        if (outcome.state === "no-room") {
            await (was === undefined ? removeNix(files) : nix({ files: was }));
            throw new Error(`There is not enough disk space here for its programs: ${outcome.detail}`.slice(0, 500));
        }
        if (outcome.state === "building") {
            say({ detail: "Its programs are being installed in the background" });
        }
    };

    return {
        kind: "environment",
        // A device may build for minutes; apps and files go on beside it, and what needed a tool gets a second try.
        independent: true,
        list: async ({ fingerprint }) => {
            const [steps, declared] = [await stepsHere(), askedOf(await nixHere())];
            if (steps.length === 0 && asksNothing(declared)) {
                return [];
            }
            const names = [
                ...steps.map((step) => step.name).filter((name) => name !== ""),
                ...declared.packages.map((attr) => attr.replace(/^intentic\./u, "")),
            ];
            const parts = [
                ...steps.map((step) => fingerprint("step", step.body.trim())),
                ...declared.packages.map((attr) => fingerprint("package", attr)),
                ...(declared.own === "" ? [] : [fingerprint("own", declared.own)]),
            ];
            return [
                {
                    id: ID,
                    label: "Installed tools",
                    credentials: false,
                    parts,
                    fingerprint: fingerprint(...parts.toSorted()),
                    ...opt("detail", names.length === 0 ? undefined : named(names)),
                    ...opt("blocked", stepsProblem(steps) === undefined ? undefined : "One of its steps works only in the image it was written for."),
                },
            ];
        },
        pack: async () => {
            const [steps, files] = [await stepsHere(), await nixHere()];
            return { document: { steps, ...opt("nix", asksNothing(askedOf(files)) ? undefined : files) }, trees: [] };
        },
        place: async (placing) => {
            const document = DocumentSchema.parse(placing.document);
            const problem = stepsProblem(document.steps) ?? (document.nix === undefined ? undefined : nixDeclarationRefusal(root, document.nix));
            if (problem !== undefined) {
                throw new Error(`These tools cannot be added here: ${problem}`.slice(0, 500));
            }
            const { was, undo: before } = await kept.before(placing, async () => ({ custom: await custom(), ...opt("nix", await nixHere()) }));

            const here = askedOf(was.nix);
            const theirs = askedOf(document.nix);
            const packages = theirs.packages.filter((attr) => NIX_ATTR.test(attr) && !here.packages.includes(attr));
            // One that asks for nothing is the one every sandbox starts with.
            const whole = document.nix !== undefined && asksNothing(here);
            const stays: string[] = [];
            // Read again: a first try may have put them there, and an agent added to them since.
            const files = (await nixHere()) ?? [];
            if (document.nix !== undefined && asksNothing(askedOf(files))) {
                await declare(document.nix, was.nix, placing.say);
            } else if (packages.length > 0) {
                const text = textOf(files);
                const merged = withNixPackages(text, [...declaredNixPackages(text), ...packages]);
                if (merged === undefined) {
                    stays.push(`Its list of programs is written by hand here, so these were not added: ${named(packages)}.`);
                } else {
                    await declare(withText(files, merged), was.nix, placing.say);
                }
            }
            if (!whole && theirs.own !== "" && theirs.own !== here.own) {
                stays.push("What was written by hand in the other sandbox's Nix list was not added.");
            }

            const { added, kept: own } = stepsLacking(was.custom, document.steps);
            if (own.length > 0) {
                stays.push(`This sandbox keeps its own steps for ${named(own)}.`);
            }
            await committingConfigWrites(services, "environment steps copied from another sandbox", () => joinSteps(services, document.steps));
            await composeEnvironment(services);
            const waiting = await overlayWaiting(services);
            if (waiting !== undefined) {
                placing.say({ detail: "Adding the tools to this sandbox" });
                await applyLive(waiting.hash, placing.signal);
            }
            const undo: z.infer<typeof UndoSchema> = {
                ...before,
                steps: added.map(stepRef),
                packages: [...packages],
                ...opt(
                    "files",
                    whole
                        ? document.nix?.filter((file) => file.path !== LOCK).map((file) => ({ path: file.path, hash: sha256Hex(file.bytesBase64) }))
                        : undefined,
                ),
            };
            const note = stays.length === 0 ? undefined : stays.join(" ");
            if (waiting !== undefined && (await overlayWaiting(services)) !== undefined) {
                return { undo, next: { kind: "rebuild", ...opt("note", note?.slice(0, 300)) } };
            }
            if (note !== undefined) {
                placing.say({ detail: note.slice(0, 200) });
            }
            return { undo };
        },
        undo: async (id, undo) => {
            const { steps, packages, files } = UndoSchema.parse(undo);
            const was = await kept.open(id, undo);
            await committingConfigWrites(services, "copied environment steps taken out", () => takeOutSteps(services, steps));
            await composeEnvironment(services);
            // What the profile already holds beyond its declaration is harmless, and goes with its next build.
            const now = await nixHere();
            if (now === undefined) {
                return;
            }
            if (files?.every((file) => now.some((each) => each.path === file.path && sha256Hex(each.bytesBase64) === file.hash)) === true) {
                if (was.nix !== undefined) {
                    await nix({ files: was.nix });
                    return;
                }
                // Names nothing rather than being gone: the profile still carries these, and would put a missing one back.
                await writeFileAtomic(join(nixDir, PACKAGES), NO_NIX_PACKAGES);
                await removeNix([...files.filter((file) => file.path !== PACKAGES), { path: LOCK }]);
                return;
            }
            const text = textOf(now);
            const left = withNixPackages(
                text,
                declaredNixPackages(text).filter((attr) => !packages.includes(attr)),
            );
            if (left !== undefined && left !== text) {
                await nix({ files: withText(now, left) });
            }
        },
    };
};
