import type { Services } from "../../../composition.js";
import { forgetAccountState, signInIdentity } from "../../../agent/providers/accounts/account-identity.js";
import type { AccountDoor } from "../../../agent/providers/provider-module.js";
import { cancelCursorLogin, cursorLoginStatus, startCursorLogin, toAccount } from "./cursor-credentials.js";

// Cursor's account door (agent/provider-module.ts): start begins a device-style flow, keeps the PKCE verifier in memory
// (never leaves the daemon), polls until sign-in completes, then mints a 90-day user key. Cursor publishes nothing about
// allowances, so its rows carry no reading: what tells two Cursor accounts apart is what each has refused, which every
// surface reads from the refusal ledger (usage/provider-refusals.ts).

// Name shown in Cursor's own dashboard API-keys list; must distinguish this sandbox from the owner's laptop so revoking
// the right key doesn't require guessing.
const keyName = (): string => `intentic sandbox (${process.env["INTENTIC_WORKSPACE_NAME"] ?? "workspace"})`;

// What the door reads: the account store, the overlay it recomposes, and the stores a forgotten account is cleared from.
export type CursorAccountDeps = Pick<Services, "composeEnvironment" | "cursorStore" | "headroom" | "providerRefusals">;

export const cursorAccountDoor = (services: CursorAccountDeps): AccountDoor => ({
    start: async () => {
        const started = await startCursorLogin({ store: services.cursorStore, keyName: keyName(), connected: () => services.composeEnvironment() });
        return { url: started.url, code: "", state: "", flow: "device", variant: "", handshake: started.handshake, expiresAt: started.expiresAt };
    },
    status: cursorLoginStatus,
    cancel: cancelCursorLogin,
    list: async () => services.cursorStore.list(),
    rename: async (id, label) => {
        const stored = await services.cursorStore.read(id);
        if (stored === undefined) {
            return undefined;
        }
        const typed = label.trim();
        // A blank label clears the override, not an empty string, so the row falls back to displayLabel's identity.
        const renamed = typed === "" ? { ...stored, label: undefined } : { ...stored, label: typed };
        await services.cursorStore.write(renamed);
        return toAccount(renamed);
    },
    identityOf: signInIdentity,
    // Clears the credential and everything filed about it (its refusals are what Cursor's rings are), then recomposes:
    // what makes the SDK bootstrap follow current accounts on a published image.
    forget: async (id) => {
        await Promise.all([services.cursorStore.clear(id), forgetAccountState(services, "cursor", id)]);
        await services.composeEnvironment();
    },
});
