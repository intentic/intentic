import { parseJsonWith } from "@intentic/base/json";
import { opt } from "../opt.js";
import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_SECOND_COMPUTER, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import {
    type NamedSecondHost,
    type NameSecondHost,
    SecondGivenSchema,
    SecondKeySchema,
    type SecondStep,
    SecondTakenSchema,
} from "@intentic/sandbox-contract/schemas/second-host";
import type { z } from "zod";
import type { SecondRecord } from "../system/standby/second.js";
import { isRefusal, type Linked, type MoveGateDeps, type MoveRefusal, resolveMove, switchedOff } from "./move-gate.js";

/* NAMING THE COMPUTER THAT TAKES THIS SANDBOX OVER (contract schemas/second-host.ts): three steps between the two
 * computers' `ic`s, carried by this daemon, which reads nothing of what they seal. It says who is named on this
 * sandbox's own volume before the second computer hears of it, so from the first moment it could take over, this copy
 * asks before it starts (system/standby/second.ts). */

export interface SecondHostDeps extends Pick<MoveGateDeps, "devices" | "manages" | "selfSlug" | "ledger" | "runFlow"> {
    readonly record: { readonly read: () => Promise<SecondRecord | undefined>; readonly write: (record: SecondRecord) => Promise<void>; readonly remove: () => Promise<void> };
    /** Announces now, so the platform's word is fresh from here on. */
    readonly announce: () => void;
}

const refused = (message: string): NamedSecondHost => ({ ok: false, message });

// Why one of the two computers cannot take part.
const unable = async (deps: Pick<MoveGateDeps, "manages">, device: Linked): Promise<MoveRefusal | undefined> => {
    const conflict = (type: string, message: string): MoveRefusal => ({ refused: type, status: 409, message });
    if (device.online !== true) {
        return conflict("offline", `${device.hostId} is not connected right now, and naming a second computer needs both. Nothing was changed.`);
    }
    if (!deviceSupports(device.facts, DEVICE_FEATURE_SECOND_COMPUTER)) {
        return conflict("unsupported", `The Intentic app on ${device.hostId} is too old to take a sandbox over. Update it there, then try again. Nothing was changed.`);
    }
    return await switchedOff(deps, device, "take a sandbox over");
};

// One step on one computer: what its ic said, or the sentence it failed with.
const stepOn = async <T>(deps: Pick<MoveGateDeps, "runFlow">, id: string, slug: string, second: SecondStep, schema: z.ZodType<T>): Promise<T | string> => {
    const flow: DeviceSandboxFlow = { op: "second", slug, second };
    let last: DeviceFlowLine | undefined;
    for await (const line of deps.runFlow(id, flow)) {
        if (line.kind !== "line") {
            last = line;
        }
    }
    if (last?.kind === "result") {
        return parseJsonWith(last.message, schema) ?? `The answer of ${id} did not read.`;
    }
    return last?.kind === "error" ? `${id}: ${last.message}` : `${id} did not answer.`;
};

/** `secondHost.name`: the computer `to`, named for this sandbox. */
export const nameSecond = async (deps: SecondHostDeps, { to, place }: NameSecondHost, now: number = Date.now()): Promise<NamedSecondHost> => {
    const slug = deps.selfSlug();
    if (slug === undefined) {
        return refused("This sandbox was not made by Intentic on one of your computers, so none can take it over.");
    }
    const resolved = await resolveMove(deps, { name: slug, to }, "allow", unable);
    if (isRefusal(resolved)) {
        return refused(resolved.refused === "same_device" ? `This sandbox runs on ${to}. Name another computer.` : resolved.message);
    }
    const { source, target } = resolved.route;
    const made = await stepOn(deps, target, slug, { step: "key" }, SecondKeySchema);
    if (typeof made === "string") {
        return refused(made);
    }
    const given = await stepOn(deps, source, slug, { step: "give", peer: made.key }, SecondGivenSchema);
    if (typeof given === "string") {
        return refused(given);
    }
    const before = await deps.record.read();
    await deps.record.write({ v: 1, host: resolved.target.label, namedAt: now, confirmedAt: now });
    const taken = await stepOn(deps, target, slug, { step: "take", sealed: given.sealed, ...opt("place", place) }, SecondTakenSchema);
    if (typeof taken === "string") {
        await (before === undefined ? deps.record.remove() : deps.record.write(before));
        return refused(taken);
    }
    deps.announce();
    return { ok: true, host: taken.host, place: given.place, ...opt("backupAt", taken.backupAt), ...opt("problem", taken.problem) };
};
