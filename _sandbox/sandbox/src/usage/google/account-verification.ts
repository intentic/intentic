import { z } from "zod";
import { apiCall } from "../translator-api-call.js";
import { asString } from "../payload.js";
import { GOOGLE_HOSTS, GOOGLE_USER_AGENT, type TranslatorAuthFile } from "../translator-usage.js";

/* WHETHER GOOGLE STILL WANTS AN ACCOUNT'S OWNER TO VERIFY IT, in Google's own answer to `loadCodeAssist`, the call the
   Antigravity client makes before anything else. An account Google stopped serving lists the tier it would be on under
   `ineligibleTiers`, reason `VALIDATION_REQUIRED`, with a fresh `validationUrl` each time it is asked. An account it
   serves names its `currentTier`, with no such reason.

   This is what tells a finished verification apart, not the quota endpoint. On 2026-11-28 Google answered
   `retrieveUserQuotaSummary` with every pool full for radarsuspam14 three seconds after refusing it a turn with "Verify
   your account to continue.", and went on refusing turns there for hours. A quota answer that lifted the bench put the
   account back in the rotation each time, and the Verify link was gone again before anyone could press it. Asked the
   same hour, `loadCodeAssist` named the two accounts still waiting on their owner and cleared the one that had been
   verified. */

// As much of the answer as the verdict needs; a tier that is malformed is skipped, never read as either verdict.
export const GoogleLoadSchema = z.object({
    currentTier: z
        .object({ id: z.string().min(1) })
        .optional()
        .catch(undefined),
    // A paid plan can sit over a base tier. Its presence is enough to withhold free-tier priority.
    paidTier: z.unknown().optional(),
    ineligibleTiers: z
        .array(z.object({ reasonCode: z.string().optional(), tierId: z.string().optional(), validationUrl: z.string().optional() }).catch({}))
        .optional()
        .catch(undefined),
});
export type GoogleLoad = z.infer<typeof GoogleLoadSchema>;

/** Google's word on one account, including which allowance it serves on once clear. */
export type GoogleVerification = { readonly wanted: true; readonly url: string } | { readonly wanted: false; readonly freeTier: boolean };

// The answer read for that word; undefined where it says neither, which proves nothing either way. A wanted verification
// with no page to send the owner to is no answer this sandbox can act on either. Google can name an active paid tier beside
// a challenge for its unused free tier: only a challenge for the current tier blocks the account (an unnamed one stays
// conservative and blocks it too).
export const verificationFromLoad = (load: GoogleLoad): GoogleVerification | undefined => {
    const wanted = load.ineligibleTiers?.find(
        (tier) =>
            tier.reasonCode === `VALIDATION_REQUIRED` &&
            (load.currentTier === undefined || tier.tierId === undefined || tier.tierId === load.currentTier.id),
    );
    if (wanted !== undefined) {
        return wanted.validationUrl?.startsWith(`https://`) === true ? { wanted: true, url: wanted.validationUrl } : undefined;
    }
    if (load.currentTier === undefined) {
        return undefined;
    }
    // Only the active tier counts. Google can list the free tier as an option on a paid account.
    const freeTier = load.currentTier.id === "free-tier" && (load.paidTier === undefined || load.paidTier === null);
    return { wanted: false, freeTier };
};

// Google's word on this account (verificationFromLoad), from the first of its hosts that gives one. Undefined where none
// could say: a check that failed proves nothing either way, and the account stays as the last check left it.
export const readGoogleVerification = async (params: {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly managementToken: string;
    readonly file: TranslatorAuthFile;
}): Promise<GoogleVerification | undefined> => {
    const authIndex = asString(params.file.auth_index);
    const project = asString(params.file.project_id);
    if (authIndex === undefined || project === undefined) {
        return undefined;
    }
    const signal = AbortSignal.timeout(10_000);
    const data = JSON.stringify({
        cloudaicompanionProject: project,
        metadata: { ideType: `ANTIGRAVITY`, platform: `PLATFORM_UNSPECIFIED`, pluginType: `GEMINI`, duetProject: project },
    });
    for (const host of GOOGLE_HOSTS) {
        const answer = await apiCall({
            ...params,
            authIndex,
            url: `${host}:loadCodeAssist`,
            endpoint: `gemini:loadCodeAssist`,
            method: `POST`,
            header: { Authorization: `Bearer $TOKEN$`, "Content-Type": `application/json`, "User-Agent": GOOGLE_USER_AGENT },
            data,
            signal,
            // an unanswered host is no answer; the next host is asked, and none leaves the account as it was.
        }).catch(() => undefined);
        const load = answer !== undefined && `payload` in answer ? GoogleLoadSchema.safeParse(answer.payload) : undefined;
        const verdict = load?.success === true ? verificationFromLoad(load.data) : undefined;
        if (verdict !== undefined) {
            return verdict;
        }
    }
    return undefined;
};
