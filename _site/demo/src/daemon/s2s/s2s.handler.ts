import type { Doors } from "../doors";
import { acceptAttestation, askVouch, attestationsList, issueVouch, removeAttestation } from "./s2sAttestations";
import { acceptContact, addContact, blockContact, changeContact, contactsList, pairHere, paired, removeContact, trustKey } from "./s2sContacts";
import { listedOnAt, listingAt, listingConsent, saveListing, searchDirectory, unlistFrom } from "./s2sDirectory";
import { checkDomain, claimDomain, dropDomain, meAt, mintRecovery, recover, rotate } from "./s2sIdentity";
import { followContact, followsList, unfollowContact } from "./s2sFollows";
import { contactTasks, decideTask } from "./s2sTasks";
import { deleteThread, edit, markRead, mediaTicket, outbox, react, send, take, threadOf, threadsList, writing } from "./s2sThreads";

// Contacts and messages, the editor's side of them, each answered against the store of the sandbox the call was sent to
// (`url`). Its public document and a message's file bytes are s2s.routes.ts's.

// This sandbox's identity, its domains and what other sandboxes vouched for it.
export const identityDoors = {
    view: (_input, { url }) => meAt(url),
    addDomain: ({ domain }, { url }) => claimDomain(url, domain),
    removeDomain: ({ domain }, { url }) => dropDomain(url, domain),
    checkDomain: ({ domain }, { url }) => checkDomain(url, domain),
    rotate: (_input, { url }) => rotate(url),
    mintRecovery: (_input, { url }) => mintRecovery(url),
    recover: ({ secret }, { url }) => recover(url, secret),
    attestations: () => attestationsList(),
    acceptAttestation: ({ message }) => acceptAttestation(message),
    removeAttestation: ({ id }) => removeAttestation(id),
    askAttestation: (ask) => askVouch(ask),
    issueAttestation: (issue) => issueVouch(issue),
} satisfies Doors<`identity`>;

// Its directory listing, the other platforms it is listed on, and a search of the directory.
export const directoryDoors = {
    listing: (_input, { url }) => listingAt(url),
    setListing: (listing, { url }) => saveListing(url, listing),
    platforms: (_input, { url }) => listedOnAt(url),
    addPlatform: ({ platform }, { url }) => listingConsent(url, platform),
    removePlatform: ({ host }, { url }) => unlistFrom(url, host),
    search: ({ q }) => searchDirectory(q ?? ``),
} satisfies Doors<`directory`>;

// Its contacts, the pairing between two of the owner's sandboxes, and the tasks contacts handed it, with the owner's
// Allow or Decline for one that waits.
export const contactsDoors = {
    list: (_input, { url }) => contactsList(url),
    toConnect: () => ({ sandboxes: [] }),
    add: (add, { url }) => addContact(url, add),
    change: ({ id, ...change }, { url }) => changeContact(url, id, change),
    remove: ({ id }, { url }) => removeContact(url, id),
    accept: ({ id, grants }, { url }) => acceptContact(url, id, grants),
    block: ({ id }, { url }) => blockContact(url, id),
    trustKey: ({ id, fingerprint }, { url }) => trustKey(url, id, fingerprint),
    pair: (request, { url }) => pairHere(url, request),
    paired: (answer, { url }) => paired(url, answer),
    tasks: (_input, { url }) => contactTasks(url),
    decideTask: ({ id, request, approve }, { url }) => decideTask(url, id, request, approve),
} satisfies Doors<`contacts`>;

export const messagesDoors = {
    threads: () => threadsList(),
    thread: ({ id }) => threadOf(id),
    removeThread: ({ id }) => deleteThread(id),
    markRead: ({ id }) => markRead(id),
    send: (message) => send(message),
    react: ({ id, ...reaction }) => react(id, reaction),
    edit: ({ id, text }) => edit(id, text),
    typing: () => writing(),
    tellTyping: () => ({ ok: true as const }),
    follows: () => followsList(),
    follow: (follow) => followContact(follow),
    unfollow: ({ id }) => unfollowContact(id),
    mediaTicket: (file) => mediaTicket(file),
    take: ({ id, ...asked }) => take(id, asked),
    outbox: () => outbox(),
} satisfies Doors<`messages`>;
