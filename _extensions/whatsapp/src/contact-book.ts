import type { AuthenticationState, LTHashState } from "baileys";
import type { Logger } from "@intentic/connector-runtime";
import type { WaStore } from "./store.js";

// The owner's saved contacts reach a linked device once, in the first app-state sync after pairing. A session that
// synced before the store existed lost them; re-reading that one collection from a snapshot brings them back.

// The app-state collection WhatsApp keeps the owner's saved contacts in.
const CONTACTS_COLLECTION = "critical_unblock_low";
// Set once the store holds the address book: from the first sync after pairing, or from the recovery resync.
const CONTACTS_SYNCED = "contacts_synced_at";

// The one call of baileys' socket this makes.
export interface AppStateSource {
    readonly resyncAppState: (collections: readonly (typeof CONTACTS_COLLECTION)[], isInitialSync: boolean) => Promise<void>;
}

// The store has the address book, so nothing needs to ask for it again.
export const noteContactBook = (store: WaStore): void => {
    if (store.meta(CONTACTS_SYNCED) === undefined) {
        store.setMeta(CONTACTS_SYNCED, String(Date.now()));
    }
};

// Never throws: a failure is logged, and the next connect tries again.
export const recoverContactBook = async (
    socket: AppStateSource,
    { creds, keys }: AuthenticationState,
    store: WaStore,
    { capabilityId, log }: { readonly capabilityId: string; readonly log: Logger },
): Promise<void> => {
    if (store.meta(CONTACTS_SYNCED) !== undefined || (creds.accountSyncCounter ?? 0) === 0) {
        return;
    }
    const versionOf = async (): Promise<LTHashState | null | undefined> =>
        (await keys.get("app-state-sync-version", [CONTACTS_COLLECTION]))[CONTACTS_COLLECTION];
    const before = store.contactCount();
    let saved: LTHashState | null | undefined;
    let failure: unknown;
    try {
        saved = await versionOf();
        // With no version on record, the resync asks for the whole collection as a snapshot, the way WhatsApp Web
        // recovers a collection it cannot trust.
        await keys.set({ "app-state-sync-version": { [CONTACTS_COLLECTION]: null } });
        await socket.resyncAppState([CONTACTS_COLLECTION], false);
    } catch (error) {
        failure = error;
    }
    let now: LTHashState | null | undefined;
    try {
        now = await versionOf();
    } catch (error) {
        // Reported with the warning below, as the reason the recovery did not complete.
        failure ??= error;
    }
    if (now === undefined || now === null) {
        // The snapshot did not land (a missing key, a refused request): put the old version back so ordinary contact
        // updates keep flowing, and try again on the next connect.
        if (saved !== undefined && saved !== null) {
            try {
                await keys.set({ "app-state-sync-version": { [CONTACTS_COLLECTION]: saved } });
            } catch (error) {
                log.error({ err: error, capabilityId }, "whatsapp could not restore the contacts collection's sync version");
            }
        }
        log.warn({ err: failure, capabilityId }, "whatsapp contact book recovery did not complete; retrying on the next connect");
        return;
    }
    store.setMeta(CONTACTS_SYNCED, String(Date.now()));
    log.info({ capabilityId, before, after: store.contactCount() }, "whatsapp contact book recovered");
};
