import type { SandboxSummary } from "@intentic/api-contract";
import { parseJsonWith } from "@intentic/base/json";
import { deviceKey } from "@intentic/ui/storage";
import { z } from "zod";
import type { MachineFace, MachineSandbox } from "./machineFace";

// The session handoff a browser carries from app.intentic.dev's cached outage screen to this sandbox's own editor.
// `ic sandbox open` writes the same shape, so this reader has no browser-only shortcuts.
const requiredText = z.string().refine((value) => value.trim() !== ``);
const CopyHandoffSchema = z.object({
    v: z.literal(1),
    session: z.object({ token: requiredText, expiresAt: z.number().finite(), email: requiredText }),
    sandbox: z.object({
        id: requiredText.optional(),
        name: requiredText.optional(),
        tier: z.enum([`guest`, `viewer`, `collaborator`, `writer`, `maintainer`, `owner`]).optional(),
    }),
});
export type CopyHandoff = z.infer<typeof CopyHandoffSchema>;

export const COPY_HELD_KEY = deviceKey(`intentic.copy.held`);

/** Serialized handoff JSON with the required fields, unexpired at `now`; unknown keys are dropped by the schema. */
export const parseCopyHandoff = (raw: string | undefined, now = Date.now()): CopyHandoff | undefined => {
    if (raw === undefined) {
        return undefined;
    }
    const parsed = parseJsonWith(raw, CopyHandoffSchema);
    return parsed !== undefined && parsed.session.expiresAt > now ? parsed : undefined;
};

const decode = (payload: string): string | undefined => {
    // Padding is not part of the contract. Checking the alphabet first also keeps atob's accepted whitespace out.
    if (!/^[A-Za-z0-9_-]+$/u.test(payload) || payload.length % 4 === 1) {
        return undefined;
    }
    try {
        const base64 = payload.replaceAll(`-`, `+`).replaceAll(`_`, `/`);
        const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, `=`));
        return new TextDecoder(`utf-8`, { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
    } catch {
        // allow(silent-catch): a malformed handoff is dropped, never shown as an editor or a sign-in error.
        return undefined;
    }
};

/** The payload after `#handoff=`, or nothing when it is not exactly the contract or has expired. */
export const decodeCopyHandoff = (payload: string, now = Date.now()): CopyHandoff | undefined => parseCopyHandoff(decode(payload), now);

/** The device-held form, read back from localStorage; malformed and expired values mean no held session. */
export const readCopyHandoff = parseCopyHandoff;

// Where the hosted app lives: its cached outage screen is what carries a browser's session over to this copy.
const COPY_APP_URL = `https://app.intentic.dev`;

/** The app's `/open` on this sandbox: with the platform down, its cached outage screen offers "Open its own copy". */
export const appOpenUrlFor = (origin: string): string => `${COPY_APP_URL}/open?url=${encodeURIComponent(new URL(origin).origin)}`;

/** The one-sandbox face: its daemon is the origin serving this page, and its session is the one just carried over. */
export const machineFaceForCopy = (handoff: CopyHandoff, origin: string): MachineFace => {
    const daemonUrl = new URL(origin).origin;
    const host = new URL(daemonUrl).host;
    const tier: SandboxSummary[`tier`] = handoff.sandbox.tier ?? `owner`;
    const sandbox: MachineSandbox = {
        slug: host,
        name: handoff.sandbox.name ?? host,
        image: null,
        platformId: handoff.sandbox.id ?? null,
        sandboxId: null,
        localPort: null,
        daemonUrl,
        tier,
        running: true,
        asleep: false,
        session: handoff.session,
        why: null,
    };
    return {
        account: { email: handoff.session.email, name: null, image: null },
        sandboxes: [sandbox],
        appUrl: COPY_APP_URL,
        machine: host,
        os: `linux`,
    };
};
