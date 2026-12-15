import type { SandboxEvacuateAsk, SandboxEvacuateLine, SandboxEvacuatePlan } from "@intentic/sandbox-contract/schemas/device-move";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { ORPCError } from "@orpc/server";
import { backgroundLines, HANDOVER, planEditorMove, startEditorMove } from "./editor-move.js";
import type { MoveGateDeps } from "./move-gate.js";
import { ownSandboxes } from "./sandbox-backups.js";

/* EMPTYING A COMPUTER (2026-12-15, sandboxMoves.evacuatePlan / sandboxMoves.evacuate): every sandbox on one of the
owner's computers moved to another, before an OS reinstall, a disk swap or retiring it. Nothing of its own: each sandbox
goes through the editor's move exactly as a single press would (editor-move.ts, its gate and its run), one after another
since one move at a time is the rule, with "wait until idle" as the board's default. A sandbox that cannot go or fails
stays where it was and the rest go on. The sandbox serving the page goes last: its move ends this daemon, and with it the
stream, at its handover. */

// The room kept free on the target beside what the sandboxes hold: an engine run to its last byte stops working.
const KEEP_FREE = 0.1;

const hostOf = (devices: readonly Device[], hostId: string): Device => {
    const device = devices.find((each) => each.hostId === hostId);
    if (device === undefined) {
        throw new ORPCError("NOT_FOUND", { message: `No connected computer is "${hostId}".` });
    }
    return device;
};

/** The sandboxes to move, in order: the asked ones (or every one `from` keeps), the page's own last. Pure. */
export const evacuationOrder = (from: Device, slugs: readonly string[] | undefined, self: string | undefined): string[] => {
    const chosen = slugs ?? ownSandboxes(from.sandboxes ?? []);
    return [...chosen.filter((slug) => slug !== self), ...chosen.filter((slug) => slug === self)];
};

/** Whether `total` bytes fit in the target's `free`, with a tenth kept. Unknown room is not a refusal. Pure. */
export const fitsIn = (total: number, free: number | undefined): boolean => free === undefined || total <= free * (1 - KEEP_FREE);

const labelOf = (from: Device, slug: string): string => from.sandboxes?.find((box) => box.slug === slug)?.name ?? slug;

export const planEvacuation = async (deps: MoveGateDeps, ask: SandboxEvacuateAsk): Promise<SandboxEvacuatePlan> => {
    const devices = await deps.devices();
    const from = hostOf(devices, ask.from);
    const to = hostOf(devices, ask.to);
    const sandboxes: SandboxEvacuatePlan["sandboxes"] = [];
    // One after another: each plan is an ic run on the source, which sizes the sandbox's volumes.
    for (const slug of evacuationOrder(from, ask.slugs, deps.selfSlug())) {
        sandboxes.push({ slug, label: labelOf(from, slug), plan: await planEditorMove(deps, { slug, to: ask.to }) });
    }
    const totalBytes = sandboxes.reduce((sum, each) => sum + (each.plan.ok ? each.plan.bytes : 0), 0);
    const freeBytes = to.facts?.disk?.freeBytes;
    const plan: SandboxEvacuatePlan = {
        from: { hostId: ask.from, name: from.label },
        to: { hostId: ask.to, name: to.label },
        sandboxes,
        totalBytes,
        fits: fitsIn(totalBytes, freeBytes),
    };
    if (freeBytes !== undefined) {
        plan.freeBytes = freeBytes;
    }
    return plan;
};

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

/** One sandbox's move, its lines passed on: how it ended. */
const moveOne = async (
    deps: MoveGateDeps,
    slug: string,
    to: string,
    push: (line: SandboxEvacuateLine) => void,
): Promise<"moved" | "handover" | { message: string }> => {
    let ended: "moved" | "handover" | { message: string } = { message: "the move ended without saying how it went" };
    for await (const line of startEditorMove(deps, { slug, to, whenIdle: true })) {
        push({ kind: "move", slug, line });
        if (line.kind === "result") {
            ended = "moved";
        } else if (line.kind === "error") {
            ended = { message: line.message };
        } else if (line === HANDOVER) {
            ended = "handover";
        }
    }
    return ended;
};

/** The moves, one after another, then the summary. Refused when the sizes the computers already reported do not fit
 * (the plan read before the press measured them; this does not measure again). */
export const evacuate = (deps: MoveGateDeps, ask: SandboxEvacuateAsk): AsyncGenerator<SandboxEvacuateLine> =>
    backgroundLines<SandboxEvacuateLine>(
        async (push) => {
            const devices = await deps.devices();
            const from = hostOf(devices, ask.from);
            const to = hostOf(devices, ask.to);
            const order = evacuationOrder(from, ask.slugs, deps.selfSlug());
            const known = order.reduce((sum, slug) => sum + (from.sandboxes?.find((box) => box.slug === slug)?.usage?.diskBytes ?? 0), 0);
            const free = to.facts?.disk?.freeBytes;
            if (!fitsIn(known, free)) {
                push({
                    kind: "error",
                    message: `${to.label} has ${gigabytes(free ?? 0)} free and these sandboxes hold ${gigabytes(known)}: they do not fit. Nothing was moved. Move fewer of them, or free room on ${to.label} first.`,
                });
                return;
            }
            const moved: string[] = [];
            const failed: { slug: string; message: string }[] = [];
            for (const [index, slug] of order.entries()) {
                push({ kind: "sandbox", slug, label: labelOf(from, slug), index, count: order.length });
                const ended = await moveOne(deps, slug, ask.to, push);
                if (ended === "handover") {
                    // This daemon is going down with its sandbox: nothing more is said here.
                    return;
                }
                if (ended === "moved") {
                    moved.push(slug);
                } else {
                    failed.push({ slug, message: ended.message });
                }
            }
            push({ kind: "done", moved, failed });
        },
        (message) => ({ kind: "error", message }),
    );
