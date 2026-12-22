import type { RawRoutes } from "@intentic/contract-serve";
import { PasskeyAssertRequestSchema, PasskeyRecoverRequestSchema } from "@intentic/sandbox-contract/schemas/system";
import { type RelinkAnswer, RelinkRequestSchema } from "@intentic/sandbox-contract/schemas/platform-link";
import { json } from "../../transport";
import { answer, inputOf, pause } from "../machine/machineKit";
import { assertionOptions, assertPasskey, recoverSession } from "./passkeys";

// Signing in at the daemon's own doors, with a passkey or a recovery code, and relinking to the platform. What a session
// then manages (passkeys, tokens, sessions) is signIn.handler.ts's.
// Spread into daemon/raw.ts's table; a route answered here is taken out of unserved.ts.

// Waiting on the platform twice (adopt, then announce), as a Reconnect does.
const RELINK_MS = 2_400;

export const signInRoutes = {
    "POST /system/passkeys/assert/options": () => answer(`POST /system/passkeys/assert/options`, assertionOptions()),
    "POST /system/passkeys/assert": async ({ request }) =>
        answer(`POST /system/passkeys/assert`, assertPasskey((await inputOf(PasskeyAssertRequestSchema, request)).response.id)),
    "POST /system/session/recover": async ({ request }) =>
        answer(`POST /system/session/recover`, recoverSession((await inputOf(PasskeyRecoverRequestSchema, request)).code)),
    // Retiring access for good: the owner's door closed (an account deleted). The page's own row is the
    // platform's to drop, which the editor asks it next.
    "POST /system/access/disable": () => json({ ok: true }),
    // A sandbox the platform lost, adopted again by the ticket the recovery screen holds and announced.
    "POST /platform/relink": async ({ request }) => {
        const { ticket } = await inputOf(RelinkRequestSchema, request);
        await pause(RELINK_MS);
        const relinked: RelinkAnswer = {
            announce: { state: `registered`, identity: `sbx_acme_shop`, at: Date.now() },
            adoption: ticket === undefined ? undefined : { status: 200, detail: `adopted into the account` },
        };
        return json(relinked);
    },
} satisfies RawRoutes;
