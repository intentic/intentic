import { createPhoneBook, PLACE_MS, type PhoneHolderAsk } from "@intentic/sandbox-contract/policy/phone-lease-book";
import type { PhoneLeaseAnswer, PhoneLeaseAsk } from "@intentic/sandbox-contract/schemas/room-ledger";

/* WHOSE TURN IT IS AT A PHONE ATTACHED TO THIS COMPUTER, BETWEEN SANDBOXES (2026-12-26). Each sandbox lends a phone to
   one of its conversations at a time (its hosts/android/phone-leases.ts); two sandboxes linked to this computer could
   still tap on the same phone at once. So the sandbox whose conversation has the phone there also takes it here, by the
   same rules (policy/phone-lease-book.ts in @intentic/sandbox-contract), with each link one holder: lent to one sandbox
   at a time, the others in line in the order they asked, a sandbox's hold ending once its calls have gone quiet or its
   share of a phone others wait for is over. Asking never waits here: a sandbox whose call waits asks again, and its place
   in line is kept PLACE_MS past its last ask. Nothing here outlives its sandbox's calls: every hold ends by itself, by a
   clock that never jumps, and this process restarting lends the phone to whoever asks first. A sandbox is told only that
   another sandbox has it, for how long, and how many are before it, never which. */

// The book's phones are this computer's: one machine.
const HERE = "";

export interface MachinePhoneLeases {
    readonly ask: (link: string, ask: PhoneLeaseAsk) => PhoneLeaseAnswer;
}

export const createMachinePhoneLeases = ({ now = () => performance.now() }: { readonly now?: () => number } = {}): MachinePhoneLeases => {
    const book = createPhoneBook();
    return {
        ask: (link, { op, serial, busyMs = 0 }) => {
            const at = now();
            const holder: PhoneHolderAsk = { machine: HERE, serial, holder: link, busyMs };
            if (op === "release") {
                book.giveBack(holder);
                book.leave(holder);
                return { lent: false };
            }
            if (book.lend(holder, at).lent) {
                return { lent: true };
            }
            book.place(holder, at + PLACE_MS);
            const line = book.line(holder);
            const ahead = Math.max(0, line.findIndex((place) => place.holder === link));
            const held = book.holderOf(holder);
            // Free, but kept for whoever is first in line, who has not come back for it yet.
            const until = held === undefined ? Math.min(line[0]?.until ?? at, at + PLACE_MS) : book.endOf(held);
            return { lent: false, heldForMs: Math.round(Math.max(0, held === undefined ? 0 : at - held.since)), freeInMs: Math.round(Math.max(0, until - at)), ahead };
        },
    };
};

let shared: MachinePhoneLeases | undefined;

/** The phone leases every link served by this process shares. */
export const machinePhoneLeases = (): MachinePhoneLeases => {
    shared ??= createMachinePhoneLeases();
    return shared;
};
