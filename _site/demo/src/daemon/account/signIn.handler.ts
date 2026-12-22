import type { Doors } from "../doors";
import { passkeysList, registerPasskey, registrationOptions, removePasskey, renewRecoveryCodes, setPasskeyPolicy } from "./passkeys";

// The ways into this sandbox, as the Access tab manages them: its passkeys, the browsers signed in, and the tokens
// programs hold. The sign-in's own doors are signIn.routes.ts's.

// Read by the Access tab on first render: one passkey the owner added from a laptop that syncs it.
export const passkeysDoors = {
    list: () => passkeysList(),
    registerOptions: () => registrationOptions(),
    register: ({ response, label }) => registerPasskey(response.id, label, response.authenticatorAttachment),
    setPolicy: ({ required }) => setPasskeyPolicy(required),
    mintRecovery: () => renewRecoveryCodes(),
    remove: ({ id }) => removePasskey(id),
} satisfies Doors<`passkeys`>;

// Every browser signed out, this one included; the editor signs straight back in, as it does from Google's credential.
export const signInDoors = { revokeSessions: () => ({ ok: true }) } satisfies Doors<`signIn`>;

const DAY = 24 * 3_600_000;

// Two tokens on the roster (one unused, one expiring) make the roster's states visible; a mint answers the once-shown value.
export const controlTokensDoors = {
    list: () => ({
        tokens: [
            {
                id: `ct_ci`,
                label: `nightly CI`,
                scope: `drive`,
                createdAt: Date.now() - 12 * DAY,
                createdBy: `ada@acme.dev`,
                expiresAt: Date.now() + 78 * DAY,
                lastUsedAt: Date.now() - 6 * 3_600_000,
            },
            { id: `ct_zed`, label: `Zed on laptop`, scope: `editor`, createdAt: Date.now() - 40 * DAY, createdBy: `ada@acme.dev` },
        ],
    }),
    mint: () => ({ id: `ct_new`, token: `***` }),
    revoke: () => ({ ok: true }),
} satisfies Doors<`controlTokens`>;
