import { readFile } from "node:fs/promises";
import { EGRESS_STATUS_FILE, EgressStatusSchema } from "@intentic/sandbox-contract/schemas/egress";

// The host writes the owner's enforced network policy into EGRESS_STATUS_FILE.

// How long one reading of the file stands: prompts are composed several times a turn, and the fence moves rarely.
const HELD_MS = 15_000;
let held: { readonly at: number; readonly fenced: boolean } | undefined;
let reading: Promise<void> | undefined;

// Whether the file says private destinations are refused right now. No file, an unreadable one or an open profile: no.
export const readEgressFenced = async (path: string = EGRESS_STATUS_FILE): Promise<boolean> => {
    try {
        const status = EgressStatusSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
        return status.success && status.data.state === "enforced" && status.data.effectiveProfile !== "open";
    } catch {
        // no file is the ordinary state of a sandbox nobody fenced
        return false;
    }
};

/** Reads the file again once the last reading has stood its time; a turn waits for it before its prompt is composed. */
export const refreshEgressFence = async (now: number = Date.now()): Promise<void> => {
    if (held !== undefined && now - held.at <= HELD_MS) {
        return;
    }
    reading ??= readEgressFenced().then((fenced) => {
        held = { at: now, fenced };
        reading = undefined;
    });
    await reading;
};

/** As last read; a composition with no turn waiting on the read (a prompt shown in settings) starts one for the next. */
export const egressFenced = (): boolean => {
    void refreshEgressFence();
    return held?.fenced ?? false;
};

export const EGRESS_FENCE_GUIDANCE =
    "Outbound traffic from this sandbox to private networks (the LAN, the machine it runs on, networks reached through a " +
    `VPN, link-local metadata) is blocked by the owner's egress policy; \`${EGRESS_STATUS_FILE}\` says what is allowed and ` +
    "what was refused. Exceptions require the owner.";
