import { execBounded } from "@intentic/base/process";
import { homeDir } from "@intentic/local-agent";
import { DEVICE_FEATURE_SANDBOX_MOVE_WARM } from "@intentic/sandbox-contract/schemas/hosts";
import { type DeviceSandbox, type MovedAway, MovedAwaySchema } from "@intentic/sandbox-contract/schemas/devices";
import { z } from "zod";
import { deviceFeatures, icCandidates } from "../ic-binary.js";
import { sharedReading } from "./ic-readings.js";

/* (2026-12-09) THE COPIES THIS MACHINE KEEPS OF SANDBOXES THAT MOVED AWAY, as `ic sandbox moved --json` answers them
   (ic's sandbox/device_move): each one's slug, the owner's name for it, the computer it went to, when, until when the
   copy is kept and how big it is. What the placement board's "Move back" offers, and why moving back is fast: the copy
   kept here is the base the move sends only the changes onto. Read only from an ic that says `sandbox-move-warm`, the
   release that has the verb; an older ic says nothing here (undefined), which is not the same as "keeps nothing". */

const MOVED_ARGS = ["sandbox", "moved", "--json"] as const;
const MOVED_TIMEOUT_MS = 30_000;

const MovedAnswerSchema = z.object({ movedAway: z.array(z.unknown()) });

/** ic's answer read as the contract's rows: a row that does not parse is dropped, not the answer. Pure. */
export const movedAwayFrom = (stdout: string): MovedAway[] | undefined => {
    const line = stdout
        .split(/\r?\n/)
        .map((text) => text.trim())
        .findLast((text) => text.startsWith("{"));
    if (line === undefined) {
        return undefined;
    }
    let json: unknown;
    try {
        json = JSON.parse(line);
    } catch {
        // allow(silent-catch): a line that is not JSON is no answer, the same as an ic that could not say
        return undefined;
    }
    const answer = MovedAnswerSchema.safeParse(json);
    return answer.success ? answer.data.movedAway.flatMap((row) => MovedAwaySchema.safeParse(row).data ?? []) : undefined;
};

const readMovedAway = async (): Promise<MovedAway[] | undefined> => {
    if (!(await deviceFeatures()).includes(DEVICE_FEATURE_SANDBOX_MOVE_WARM)) {
        return undefined;
    }
    for (const candidate of icCandidates(process.platform, homeDir())) {
        // candidates are tried in order; ENOENT means try the next, and any other failure is "could not say"
        const answer = await execBounded(candidate, [...MOVED_ARGS], { timeoutMs: MOVED_TIMEOUT_MS }).then(
            ({ stdout }) => stdout,
            (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? undefined : ""),
        );
        if (answer !== undefined) {
            return movedAwayFrom(answer);
        }
    }
    return undefined;
};

// Held as long as the listing (sandbox-fleet.ts FLEET_HELD_MS), and dropped by every changing `ic` run of this agent:
// a move that just parked a copy shows it on the next read.
const reading = sharedReading(readMovedAway, { heldMs: 30_000 });

/** The copies kept here, or undefined when this machine's ic cannot say. */
export const movedAway = (): Promise<MovedAway[] | undefined> => reading.get();

export type SandboxListing<Row = DeviceSandbox> = readonly Row[] | { readonly sandboxes: readonly Row[]; readonly movedAway?: readonly MovedAway[] };

/** list_sandboxes' answer: the bare rows every daemon reads, or, asked for the kept copies, `{ sandboxes, movedAway }`
 *  with `movedAway` left out when this machine's ic cannot say. Pure. */
export const listingAnswer = <Row>(sandboxes: readonly Row[], asked: boolean, kept: readonly MovedAway[] | undefined): SandboxListing<Row> =>
    !asked ? sandboxes : kept === undefined ? { sandboxes } : { sandboxes, movedAway: kept };
