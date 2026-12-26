import { createRoomLedger, type RoomLedger } from "@intentic/sandbox-contract/policy/room-ledger-book";

// WHAT THE SANDBOXES ON THIS COMPUTER'S MEMORY POOLS HOLD (2026-12-26): the ledger every link this process serves tells
// and is answered from (policy/room-ledger-book.ts in @intentic/sandbox-contract has its rules), one per process, so a
// sandbox asks the computer's own side, which every sandbox on it reaches (the sandbox's hosts/host-memory.ts).

let shared: RoomLedger | undefined;

/** The ledger every link served by this process shares. */
export const roomLedger = (): RoomLedger => {
    shared ??= createRoomLedger();
    return shared;
};
