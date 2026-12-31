import { readStored, storedId, writeStored } from "@intentic/sandbox-contract/embed";
import { pageScript } from "./challenge.js";

// Visitor identity is a thread key (ephemeral, minted here) or, after sign-in, a Google ID token the daemon verifies. A
// typed display name is not identity; it rides as unverified `displayName`.

// Keys are namespaced per automation, so two Visitor chats on one site are two threads and clearing one leaves the other
// signed in. Storage that refuses degrades to a fresh thread per load (embed helpers' rule).
const key = (automationId: string, name: string): string => `intentic.visitor-chat.${automationId}.${name}`;

// The visitor's thread id, minted once and kept; a follow-up message lands in the same conversation only when this
// does.
export const visitorConversationId = (automationId: string): string => storedId(key(automationId, "conversation"));

// The secret this browser proves the thread is its own with (the contract's `key`): the thread's id reaches the agent and
// its logs, and whoever had it alone could read the conversation. Minted with the thread and dropped with it.
export const visitorKey = (automationId: string): string => storedId(key(automationId, "key"));

export const storedDisplayName = (automationId: string): string | undefined => readStored(key(automationId, "name"));
export const storeDisplayName = (automationId: string, name: string): void => writeStored(key(automationId, "name"), name);

// How far this visitor has read their conversation, which is what the launcher's dot is measured from. Per automation, not
// per conversation, since starting a new chat rewinds it to zero anyway.
export const storedCursor = (automationId: string): number => Math.max(0, Number(readStored(key(automationId, "cursor")) ?? 0) || 0);
export const storeCursor = (automationId: string, cursor: number): void => writeStored(key(automationId, "cursor"), String(cursor));

// Whether this browser has ever written to this guest. Nothing can be queued for a thread that never spoke, so this is
// what keeps a visitor who only ever reads the page from polling for replies that cannot exist.
export const storedSpoke = (automationId: string): boolean => readStored(key(automationId, "spoke")) === "1";
export const storeSpoke = (automationId: string): void => writeStored(key(automationId, "spoke"), "1");

/** What was being written, and what was sent while nobody was there to take it: both outlive a page the visitor leaves. */
export const storedDraft = (automationId: string): string => readStored(key(automationId, "draft")) ?? "";
export const storeDraft = (automationId: string, text: string): void => writeStored(key(automationId, "draft"), text);
export interface Unsent {
    readonly nonce: string;
    readonly text: string;
    readonly at: number;
    readonly answers?: number | undefined;
}
export const storedUnsent = (automationId: string): readonly Unsent[] => {
    try {
        const held: unknown = JSON.parse(readStored(key(automationId, "unsent")) ?? "[]");
        // SAFETY: written below by this widget alone; one that is not a list is nothing held.
        return Array.isArray(held) ? (held as Unsent[]) : [];
    } catch {
        // cut short as it was written: nothing of it can be sent
        return [];
    }
};
export const storeUnsent = (automationId: string, unsent: readonly Unsent[]): void => writeStored(key(automationId, "unsent"), JSON.stringify(unsent));

// New chat: drops the thread and everything measured against it. A typed name and Google session belong to the person,
// not the thread.
export const resetConversation = (automationId: string): string => {
    const minted = crypto.randomUUID();
    writeStored(key(automationId, "conversation"), minted);
    writeStored(key(automationId, "key"), "");
    writeStored(key(automationId, "cursor"), "0");
    writeStored(key(automationId, "spoke"), "0");
    writeStored(key(automationId, "unsent"), "[]");
    return minted;
};

// Uses the site's own client id: GIS tokens are scoped to an authorized origin. Renders the button (not One Tap) into a
// light-DOM container; Google's iframe needs the real document.

interface GoogleIdentityServices {
    accounts: {
        id: {
            initialize: (options: { client_id: string; callback: (response: { credential: string }) => void }) => void;
            renderButton: (parent: HTMLElement, options: { theme: string; size: string; width?: number; text?: string }) => void;
        };
    };
}

const loadGis = pageScript<GoogleIdentityServices>("https://accounts.google.com/gsi/client", "google", "Google sign-in failed to load");

interface GoogleSignIn {
    readonly idToken: string;
}

// Renders Google's button into `container`, resolving with the ID token on sign-in; never resolves if they don't. The
// caller must keep the panel open and composer disabled meanwhile.
export const renderGoogleSignIn = async (container: HTMLElement, clientId: string): Promise<GoogleSignIn> => {
    const gis = await loadGis();
    return new Promise<GoogleSignIn>((resolve) => {
        gis.accounts.id.initialize({ client_id: clientId, callback: (response) => resolve({ idToken: response.credential }) });
        gis.accounts.id.renderButton(container, { theme: "outline", size: "large", text: "signin_with" });
    });
};
