import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { OkSchema } from "../schemas/shared.js";
import {
    PasskeyPolicyAnswerSchema,
    PasskeyPolicySchema,
    PasskeyRegisteredSchema,
    PasskeyRegisterRequestSchema,
    PasskeysListSchema,
    RecoveryCodesSchema,
    RegistrationOptionsSchema,
} from "../schemas/system.js";

// One's own passkeys are identity, like staying signed in; the policy and recovery codes are the owner's own door, so
// they stay ownership's whoever else runs the sandbox. The two registration calls carry the WebAuthn ceremony's options
// out and its response back, the shapes the browser's own parser reads and writes. Signing in with a passkey has no
// bearer yet, since it is how one is minted, and stays on raw doors (`POST /system/passkeys/assert`).
const passkeyRoute = procedure.meta({ panel: false, control: "never" });
const ownPasskey = passkeyRoute.meta({ floor: "viewer", guest: true });
const ownersDoor = passkeyRoute.meta({ floor: "owner" });

export const passkeysContract = {
    list: passkeyRoute
        .route({
            method: "GET",
            path: "/system/passkeys",
            summary: "The passkeys that sign in to this sandbox",
            description:
                "Your own; the owner sees everyone's, and whoever runs people and access everyone's but the owner's. Says too whether this sandbox requires a passkey.",
        })
        .meta({ guest: true })
        .output(PasskeysListSchema),
    registerOptions: ownPasskey
        .route({
            method: "POST",
            path: "/system/passkeys/register/options",
            summary: "Begin adding a passkey",
            description: "The options for the browser's `navigator.credentials.create`, with a challenge that is good for one registration.",
        })
        .meta({ enrolment: true })
        .output(RegistrationOptionsSchema),
    register: ownPasskey
        .route({
            method: "POST",
            path: "/system/passkeys/register",
            summary: "Finish adding a passkey",
            description:
                "Takes what the browser answered and keeps the passkey. A session that held no passkey proof is upgraded on the spot: the answer carries a new one that does.",
        })
        .meta({ enrolment: true })
        .input(PasskeyRegisterRequestSchema)
        .output(PasskeyRegisteredSchema),
    setPolicy: ownersDoor
        .route({
            method: "POST",
            path: "/system/passkeys/policy",
            summary: "Require a passkey to open this sandbox, or stop",
            description:
                "Needs a passkey of the owner's own first. Turning it on signs out every browser that proved none, and answers one-time recovery codes, shown once; turning it off forgets them.",
        })
        .input(PasskeyPolicySchema)
        .output(PasskeyPolicyAnswerSchema),
    mintRecovery: ownersDoor
        .route({
            method: "POST",
            path: "/system/passkeys/recovery",
            summary: "Get new recovery codes",
            description: "A fresh set of one-time codes, shown once; the old ones stop working.",
        })
        .output(RecoveryCodesSchema),
    // The handler holds another member's to whoever runs people and access, and the owner's to the owner.
    remove: ownPasskey
        .route({
            method: "DELETE",
            path: "/system/passkeys/{id}",
            summary: "Remove a passkey",
            description:
                "Signs out whatever it signed in. Whoever runs people and access may remove another member's, and only the owner the owner's. The owner's last one cannot go while a passkey is required.",
        })
        .input(z.object({ id: z.string() }))
        .output(OkSchema),
};
