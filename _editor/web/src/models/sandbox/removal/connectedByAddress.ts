import type { SandboxSummary } from "@intentic/api-contract";

// A ROW THAT ONLY POINTS AT A SANDBOX: one the owner connected by its address (Add sandbox ▸ Connect,
// features/setup/add/useAddAttach.ts), whose home is another platform or no platform at all. This platform never set it
// up, never runs it and never heard from it with this row's token: the attach writes the address and nothing else, while
// a check-in (announce-row.ts) writes the address and the daemon's version together. Taking the row off the account is
// then a disconnect and nothing more: the sandbox, its chats and files stay where they are, and the container is not
// this account's to delete from here.
//
// `identityPinned` says it outright for one this platform's directory lists on its own signed word (listedOn.ts); a row
// whose pin did not take is still known by the address no daemon ever confirmed.

export const connectedByAddress = (row: SandboxSummary): boolean =>
    row.tier === `owner` && row.hosted === null && row.daemonUrl !== null && (row.identityPinned === true || (row.daemonVersion ?? null) === null);
