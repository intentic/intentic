import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import { watch } from "vue";
import type { PhoneSummary, PhoneWakeRegistration } from "@intentic/sandbox-contract/schemas/phone";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";

// Making a phone wakeable, the editor's half. The sandbox wakes a sleeping phone through the platform's push relay,
// and registering a phone there needs the owner signed in to the platform, which only this page is. So when the
// roster says a phone has a push token nobody registered (`wake: "register"`), this registers it with the relay and
// hands the channel to the sandbox. The phone's token is not a credential; the channel's secret goes from the platform
// straight to the sandbox and is never shown.

// Loaded on use: the platform client reads window.env on import, which exists only in a real page.
const platformApi = async () => (await import("../../../lib/useApi.js")).apiClient;

export type WakeOutcome = `ready` | `unavailable` | `failed`;

// What the relay answered, as the sandbox stores it; the platform's grant is the channel's address and its secret.
const registrationOf = (
    token: string,
    grant: { readonly deviceId: string; readonly secret: string; readonly url: string },
): PhoneWakeRegistration => ({
    token,
    channel: { kind: `relay`, url: grant.url, deviceId: grant.deviceId, secret: grant.secret },
});

// Registers one phone's current token, once; `unavailable` when the platform has no relay for Android (a self-hosted
// platform without a Firebase key), which leaves the phone answering only while its app is open.
export const registerPhoneWake = async (
    phone: Pick<PhoneSummary, `id` | `wake` | `facts`>,
    deps: {
        readonly register?: (token: string) => Promise<{ readonly deviceId: string; readonly secret: string; readonly url: string }>;
        // Hands the sandbox the channel; rejects when it refuses or cannot be reached.
        readonly hand?: (id: string, registration: PhoneWakeRegistration) => Promise<void>;
    } = {},
): Promise<WakeOutcome | undefined> => {
    const token = phone.facts?.wake?.fcm;
    if (phone.wake !== `register` || token === undefined) {
        return undefined;
    }
    const same = sandboxScopeGuard();
    let grant: { readonly deviceId: string; readonly secret: string; readonly url: string };
    try {
        grant = await (deps.register ?? (async (fcm: string) => (await platformApi()).push.register({ platform: `android`, token: fcm })))(token);
    } catch (caught) {
        return (caught as { status?: unknown; code?: unknown } | undefined)?.code === `NOT_FOUND` ? `unavailable` : `failed`;
    }
    if (!same()) {
        return undefined;
    }
    const hand =
        deps.hand ??
        (async (id: string, input: PhoneWakeRegistration): Promise<void> => {
            await sandboxRaw(`POST /system/phones/{id}/wake`, { params: { id }, input });
        });
    try {
        await hand(phone.id, registrationOf(token, grant));
        return `ready`;
        // allow(silent-catch): a sandbox that cannot be reached leaves the phone as unwakeable as one that refused, which `failed` tells the caller.
    } catch {
        return `failed`;
    }
};

type WakePhone = Pick<PhoneSummary, `id` | `wake` | `facts`>;
const tokenKey = (phone: WakePhone): string => JSON.stringify([phone.id, phone.facts?.wake?.fcm]);
// Keep the outcome for the pairing dialog, including a failure. A fresh token gets a fresh attempt.
const attempted = sandboxRef(() => new Map<string, WakeOutcome | undefined>());
export const wakeOutcome = (phone: WakePhone): WakeOutcome | undefined => attempted.value.get(tokenKey(phone));

const registerWakeOnce = async (phone: WakePhone, register: typeof registerPhoneWake): Promise<WakeOutcome | undefined> => {
    const key = tokenKey(phone);
    const outcomes = attempted.value;
    if (phone.wake !== `register` || phone.facts?.wake?.fcm === undefined || outcomes.has(key)) {
        return undefined;
    }
    outcomes.set(key, undefined);
    const result = await register(phone);
    outcomes.set(key, result);
    return result;
};

export const followPhoneWake = (
    roster: {
        readonly peers: { readonly value: readonly WakePhone[] };
        readonly refresh: () => Promise<void>;
        readonly canShip?: { readonly value: boolean };
    },
    register = registerPhoneWake,
): void => {
    const same = sandboxScopeGuard();
    const eligible = (): readonly WakePhone[] => roster.canShip?.value === false ? [] : roster.peers.value;
    watch(
        () => JSON.stringify(eligible().filter((phone) => phone.wake === `register`).map(tokenKey).sort()),
        () => {
            for (const phone of eligible()) {
                void registerWakeOnce(phone, register).then((outcome) => outcome === `ready` && same() ? roster.refresh() : undefined);
            }
        },
        { immediate: true },
    );
};
