import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxIdOfDaemonUrl } from "@intentic/sandbox-contract/ids/hostnames";

// A ROW THAT ONLY POINTS AT A SANDBOX: one the owner connected by its address (Add sandbox ▸ Connect,
// features/setup/add/useAddAttach.ts), whose home is another platform or no platform at all. This platform never set it
// up, never runs it and never heard from it with this row's token: the attach writes the address and nothing else, while
// a check-in (announce-row.ts) writes the address and the daemon's version together. Two things follow:
//
// - Taking the row off the account is a disconnect and nothing more: the sandbox, its chats and files stay where they
//   are, and the container is not this account's to delete from here.
// - The row's connect token is one this platform made for the row, not the one the sandbox runs with. The id derived from
//   it names no sandbox, and the platform's word for a reader, which carries that id, is refused there
//   (sandboxTarget.ts, endpoint/addressingOf.ts).
//
// The ids say it outright where both are known: the address of a sandbox carries the id of the token it runs with, and
// the loopback name this platform gives the row carries the id of the row's. Else `identityPinned` does, for one this
// platform's directory lists on its own signed word (listedOn.ts); a row whose pin did not take is still known by the
// address no daemon ever confirmed.

type AddressedRow = Pick<SandboxSummary, `tier` | `hosted` | `daemonUrl` | `localHostname` | `identityPinned` | `daemonVersion`>;

// The id in the row's loopback name, `<id>.local.<zone>` (sandbox-contract ids/hostnames.ts localHostname).
const idOfRowToken = (localHostname: string | null | undefined): string | undefined => /^([0-9a-f]{12})\.local\./.exec(localHostname ?? ``)?.[1];

export const connectedByAddress = (row: AddressedRow): boolean => {
    if (row.tier !== `owner` || row.hosted !== null || row.daemonUrl === null) {
        return false;
    }
    const answers = sandboxIdOfDaemonUrl(row.daemonUrl);
    const named = idOfRowToken(row.localHostname);
    if (answers !== undefined && named !== undefined) {
        return answers !== named;
    }
    return row.identityPinned === true || (row.daemonVersion ?? null) === null;
};
