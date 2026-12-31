// SANDBOX-TO-SANDBOX: every wire and editor shape of contacts, messages and calls,
// imported from here. s2s-identity.ts: the identity document, keys, addresses and grants. s2s-wire.ts: the envelope, its
// payload kinds, the doors' refusals, sessions and calls. s2s-views.ts: what the Contacts tab and the `messages` command
// read and send, and the pairing exchange. s2s-files.ts: the `files` grant, its calls and the mirror's
// status. s2s-live.ts: voice and video calls. s2s-directory.ts: the directory card, the listing and a search. contact-need.ts: the card an agent raises to add
// or accept a contact. s2s-copy.ts: copying between two sandboxes of one owner. The primitives that make and check them are protocol/s2s/ (`@intentic/sandbox-contract/s2s`).
export * from "./s2s-identity.js";
export * from "./s2s-files.js";
export * from "./s2s-live.js";
export * from "./s2s-wire.js";
export * from "./s2s-views.js";
export * from "./s2s-directory.js";
export * from "./contact-need.js";
export * from "./s2s-copy.js";
