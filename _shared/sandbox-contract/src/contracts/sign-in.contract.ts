import { procedure } from "../protocol/route-meta.js";
import { OkSchema } from "../schemas/shared.js";

// The browsers signed in to this sandbox. Signing in itself is the sessions' own doors (system.session, the passkey and
// recovery doors); closing the sandbox to every browser for good stays repeatable after a partial attempt, so its raw
// route does its own owner check (`POST /system/access/disable`).
export const signInContract = {
    revokeSessions: procedure
        .route({
            method: "POST",
            path: "/system/sessions/revoke",
            summary: "Sign out every browser",
            description: "Every session for this sandbox stops working at once, yours included, and everything they hold open is closed. Nobody loses access: each signs in again.",
        })
        .meta({ panel: false, control: "never" })
        .output(OkSchema),
};
