import type {
    S2sAttestations,
    S2sContact,
    S2sContactTask,
    S2sContactTasks,
    S2sContactsList,
    S2sDirectoryResults,
    S2sFollow,
    S2sFollows,
    S2sFollowSet,
    S2sListingView,
    S2sGrantsInput,
    S2sMe,
    S2sMessageSendOutcome,
    S2sOutbox,
    S2sPairingAnswer,
    S2sRecoveryMinted,
    S2sReact,
    S2sThread,
    S2sThreadMessage,
    S2sThreadsList,
    S2sTyping,
    SandboxIdentity,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { S2sListingConsent, S2sListingPlatforms } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { hasInjectionContext, inject, type InjectionKey } from "vue";
import { type ProcedureInput, sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { daemonContactPairingApi } from "../../components/contactPairing";
import { type MessageFilesApi, messageFilesApi } from "./messageFilesApi";

// THE CONTACTS TAB'S ONE SEAM to the daemon: every s2s route the tab calls, by what it does. The real one is the
// contract's `identity`, `directory`, `contacts` and `messages` procedures; a message's files are read in
// messageFilesApi.ts. A pairing's far half is posted on the other sandbox under the reader's session there
// (components/contactPairing.ts, shared with a conversation's contact and route cards), as the listing's platform calls are
// on a sandbox just attached (`listingApiAt`). Injected through MESSAGES_API so a suite hands a composable its fake.

// What each write takes, as the procedure's own input schema reads it (defaults left to the daemon), less the id its path names.
export type S2sMessageSendInput = ProcedureInput<`messages.send`>;
export type S2sContactAddInput = ProcedureInput<`contacts.add`>;
export type S2sContactChangeInput = Omit<ProcedureInput<`contacts.change`>, `id`>;
export type S2sPairedInput = ProcedureInput<`contacts.paired`>;
export type S2sPairingRequestInput = ProcedureInput<`contacts.pair`>;
export type S2sAttestationAskInput = ProcedureInput<`identity.askAttestation`>;
export type S2sAttestationIssueInput = ProcedureInput<`identity.issueAttestation`>;
export type S2sListingWrite = ProcedureInput<`directory.setListing`>;
/** A directory search as the editor asks it: the words typed, and the filters it may narrow by. */
export type S2sDirectorySearch = ProcedureInput<`directory.search`>;

export interface MessagesApi extends MessageFilesApi {
    readonly threads: () => Promise<S2sThreadsList>;
    readonly thread: (id: string) => Promise<S2sThread>;
    readonly markRead: (id: string) => Promise<void>;
    readonly deleteThread: (id: string) => Promise<void>;
    readonly send: (message: S2sMessageSendInput) => Promise<S2sMessageSendOutcome>;
    /** Leaves a reaction on a message or takes it back, and tells its contact; answers the message as it then stands. */
    readonly react: (message: string, reaction: S2sReact) => Promise<S2sThreadMessage>;
    /** Gives a message the reader sent new words, and tells its contact. */
    readonly edit: (message: string, text: string) => Promise<S2sThreadMessage>;
    /** The contacts somebody is writing at now. */
    readonly typing: () => Promise<S2sTyping>;
    /** Tells a contact the reader is writing to it, or stopped. */
    readonly tellTyping: (contact: string, on: boolean) => Promise<void>;
    /** The chats here that hear everything a contact sends, or everything in one of its threads. */
    readonly follows: () => Promise<S2sFollows>;
    /** Has a chat follow a contact; again for the same chat replaces what it is to do. */
    readonly follow: (follow: S2sFollowSet) => Promise<S2sFollow>;
    readonly unfollow: (id: string) => Promise<void>;
    readonly outbox: () => Promise<S2sOutbox>;
    readonly contacts: () => Promise<S2sContactsList>;
    readonly addContact: (add: S2sContactAddInput) => Promise<S2sContact>;
    readonly changeContact: (id: string, change: S2sContactChangeInput) => Promise<S2sContact>;
    readonly removeContact: (id: string) => Promise<void>;
    readonly acceptContact: (id: string, grants: S2sGrantsInput) => Promise<S2sContact>;
    readonly blockContact: (id: string) => Promise<S2sContact>;
    readonly trustKey: (id: string, fingerprint: string) => Promise<S2sContact>;
    readonly paired: (paired: S2sPairedInput) => Promise<S2sContact>;
    /** The tasks contacts handed this sandbox, cut to the contacts the reader may use; waiting ones first. */
    readonly tasks: () => Promise<S2sContactTasks>;
    /** Allow (`approve`) or decline a contact's task that waits for the owner: the owner's or a maintainer's. */
    readonly decideTask: (contact: string, request: string, approve: boolean) => Promise<S2sContactTask>;
    /** POST /s2s/pairings on another of the reader's sandboxes, under their session there. */
    readonly pairAt: (sandboxId: string, request: S2sPairingRequestInput) => Promise<S2sPairingAnswer>;
    readonly me: () => Promise<S2sMe>;
    /** The public document alone (GET /s2s/identity), which needs no floor: what a reader below maintainer pairs with. */
    readonly identity: () => Promise<SandboxIdentity>;
    readonly addDomain: (domain: string) => Promise<S2sMe>;
    readonly removeDomain: (domain: string) => Promise<S2sMe>;
    readonly checkDomain: (domain: string) => Promise<S2sMe>;
    readonly rotate: () => Promise<S2sMe>;
    readonly mintRecovery: () => Promise<S2sRecoveryMinted>;
    readonly recover: (secret: string) => Promise<S2sMe>;
    /** What other sandboxes vouched for and this identity carries, each checked against it: a maintainer's read. */
    readonly attestations: () => Promise<S2sAttestations>;
    /** Adds the vouch a contact's `attestation.issued` message carried, once it verifies here. */
    readonly acceptAttestation: (message: string) => Promise<S2sAttestations>;
    readonly removeAttestation: (id: string) => Promise<S2sAttestations>;
    /** Asks a sandbox contact to vouch for this sandbox. */
    readonly askVouch: (ask: S2sAttestationAskInput) => Promise<S2sMessageSendOutcome>;
    /** Vouches for a sandbox contact, signed by this sandbox's key, and sends it. */
    readonly issueVouch: (issue: S2sAttestationIssueInput) => Promise<S2sMessageSendOutcome>;
    /** Whether this sandbox is listed in the platform's directory, what its card says and where the listing stands. */
    readonly listing: () => Promise<S2sListingView>;
    /** Lists, unlists or rewords this sandbox's card: the owner's or a maintainer's. */
    readonly saveListing: (listing: S2sListingWrite) => Promise<S2sListingView>;
    /** Searches the platform's directory, each card checked by the daemon at its own address first. */
    readonly directory: (search: S2sDirectorySearch) => Promise<S2sDirectoryResults>;
    /** The platforms this sandbox is listed on besides its home, and which row its home knows it by (listedOn.ts). */
    readonly listingPlatforms: () => Promise<S2sListingPlatforms>;
    /** This sandbox's signed consent to be listed on `platform` under the reader's account, which also adds it there. */
    readonly listingConsent: (platform: string) => Promise<S2sListingConsent>;
    /** Stops listing it on the platform at `host` (`api.intentic.dev`), its card there withdrawn. */
    readonly removeListingPlatform: (host: string) => Promise<S2sListingPlatforms>;
}

/** The daemon's own, for what outlives any component that could be handed another (messageStills.ts). */
export const sandboxMessagesApi: MessagesApi = {
    threads: () => sandboxRpc.messages.threads(),
    thread: (id) => sandboxRpc.messages.thread({ id }),
    markRead: async (id) => {
        await sandboxRpc.messages.markRead({ id });
    },
    deleteThread: async (id) => {
        await sandboxRpc.messages.removeThread({ id });
    },
    send: (message) => sandboxRpc.messages.send(message),
    ...messageFilesApi(),
    react: (message, reaction) => sandboxRpc.messages.react({ id: message, ...reaction }),
    edit: (message, text) => sandboxRpc.messages.edit({ id: message, text }),
    typing: () => sandboxRpc.messages.typing(),
    tellTyping: async (contact, on) => {
        await sandboxRpc.messages.tellTyping({ id: contact, on });
    },
    follows: () => sandboxRpc.messages.follows(),
    follow: (follow) => sandboxRpc.messages.follow(follow),
    unfollow: async (id) => {
        await sandboxRpc.messages.unfollow({ id });
    },
    outbox: () => sandboxRpc.messages.outbox(),
    contacts: () => sandboxRpc.contacts.list(),
    addContact: (add) => sandboxRpc.contacts.add(add),
    changeContact: (id, change) => sandboxRpc.contacts.change({ id, ...change }),
    removeContact: async (id) => {
        await sandboxRpc.contacts.remove({ id });
    },
    acceptContact: (id, grants) => sandboxRpc.contacts.accept({ id, grants }),
    blockContact: (id) => sandboxRpc.contacts.block({ id }),
    trustKey: (id, fingerprint) => sandboxRpc.contacts.trustKey({ id, fingerprint }),
    tasks: () => sandboxRpc.contacts.tasks(),
    decideTask: (contact, request, approve) => sandboxRpc.contacts.decideTask({ id: contact, request, approve }),
    // Pairing's own four calls (components/contactPairing.ts), which a conversation's contact and route cards make too.
    ...daemonContactPairingApi,
    addDomain: (domain) => sandboxRpc.identity.addDomain({ domain }),
    removeDomain: (domain) => sandboxRpc.identity.removeDomain({ domain }),
    checkDomain: (domain) => sandboxRpc.identity.checkDomain({ domain }),
    rotate: () => sandboxRpc.identity.rotate(),
    mintRecovery: () => sandboxRpc.identity.mintRecovery(),
    recover: (secret) => sandboxRpc.identity.recover({ secret }),
    attestations: () => sandboxRpc.identity.attestations(),
    acceptAttestation: (message) => sandboxRpc.identity.acceptAttestation({ message }),
    removeAttestation: (id) => sandboxRpc.identity.removeAttestation({ id }),
    askVouch: (ask) => sandboxRpc.identity.askAttestation(ask),
    issueVouch: (issue) => sandboxRpc.identity.issueAttestation(issue),
    listing: () => sandboxRpc.directory.listing(),
    saveListing: (listing) => sandboxRpc.directory.setListing(listing),
    directory: (search) => sandboxRpc.directory.search(search),
    listingPlatforms: () => sandboxRpc.directory.platforms(),
    listingConsent: (platform) => sandboxRpc.directory.addPlatform({ platform }),
    removeListingPlatform: (host) => sandboxRpc.directory.removePlatform({ host }),
};

/** The listing's platform calls on a sandbox by id, under the reader's session there, which need not be the active one:
 *  what the attach lane lists a sandbox just attached with (listedOn.ts `listHereQuietly`). */
export const listingApiAt = (sandboxId: string): Pick<MessagesApi, `listingPlatforms` | `listingConsent` | `removeListingPlatform`> => ({
    listingPlatforms: () => sandboxRpc.directory.platforms(undefined, { context: { at: sandboxId } }),
    listingConsent: (platform) => sandboxRpc.directory.addPlatform({ platform }, { context: { at: sandboxId } }),
    removeListingPlatform: (host) => sandboxRpc.directory.removePlatform({ host }, { context: { at: sandboxId } }),
});

export const MESSAGES_API: InjectionKey<MessagesApi> = Symbol.for(`intentic.messages-api`);

/** The seam an ancestor provided, or the daemon's own; outside a setup (a plain handler) always the daemon's. */
export const useMessagesApi = (): MessagesApi => (hasInjectionContext() ? inject(MESSAGES_API, sandboxMessagesApi) : sandboxMessagesApi);
