import type { RemoteAllow } from "@intentic/sandbox-contract/schemas/device-remote";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { HOST_NATIVE_ENVIRONMENT } from "@intentic/sandbox-contract/schemas/hosts";
import type { PhoneConfig, PhoneFacts } from "@intentic/sandbox-contract/schemas/phone";
import { PHONE_REMOTE_FEATURE, PHONE_WAKE_WAIT_MS } from "@intentic/sandbox-contract/protocol/doors/phone-protocol";
import type { RemoteLink } from "../hosts/remote/remote-access.js";
import type { PhoneHub } from "./phone-peer.js";
import type { PhoneWake } from "./phone-wake.js";

/* A PHONE'S SCREEN, FOR A PERSON HERE (2026-12-27): the phone's half of hosts/remote/remote-access.ts, which it answers as
   a computer's machine agent does. The app itself does remoted's part: asked `remoteStart`, it dials netd's device uplink
   and serves the one route a screen needs, so netd, the media token and the editor's picture are a computer's.

   A phone is asleep most of the time, so not being connected is no refusal: opening its screen wakes it, as an agent's
   tool call does, and only one that did not come is refused, in its door's own sentence. */

type Hub = Pick<PhoneHub, "client" | "online" | "offline" | "state" | "whenOnline">;

export interface PhoneRemoteParts {
    readonly hub: () => Hub;
    readonly wake: () => Pick<PhoneWake, "send">;
    readonly cards: () => Promise<readonly Capability[]>;
}

// Why an app that said this of itself cannot show its screen: nothing held of it yet is no reason, and whether it is
// paused is the phone's own to say when asked, since what is held of that may be old. Pure.
const refusalOf = (phone: string, facts: Pick<PhoneFacts, "features"> | undefined): string | undefined =>
    facts === undefined || facts.features?.includes(PHONE_REMOTE_FEATURE) === true
        ? undefined
        : `The Intentic app on "${phone}" is too old to show its screen here. Update it on the phone, then try again.`;

const allowsOf = (config: Partial<PhoneConfig> | undefined): RemoteAllow => ({
    view: config?.remoteView === "on",
    control: config?.remoteControl === "on",
    terminal: false,
});

const phoneCard = (cards: readonly Capability[], id: string): Extract<Capability, { kind: "phone" }> | undefined =>
    cards.find((card): card is Extract<Capability, { kind: "phone" }> => card.kind === "phone" && card.id === id);

const NO_SENSORS = "is a phone: this sandbox cannot listen through it.";

export const phoneRemoteLink = ({ hub, wake, cards }: PhoneRemoteParts): RemoteLink => {
    // The phone holding its socket, woken for it when it is asleep.
    const awake = async (id: string): Promise<NonNullable<ReturnType<Hub["client"]>>> => {
        if (!hub().online(id) && (await wake().send(id))) {
            await hub().whenOnline(id, PHONE_WAKE_WAIT_MS);
        }
        const client = hub().client(id);
        if (client === undefined) {
            throw new Error(hub().offline(id));
        }
        return client;
    };
    return {
        refusal: (id) => refusalOf(id, hub().state(id).facts),
        online: (id) => hub().online(id),
        start: async (id, { iceServers: _peerless, ...input }) => {
            const client = await awake(id);
            // Asked again of the phone that came: before it did, what it can do may not have been known.
            const refused = refusalOf(id, hub().state(id).facts);
            if (refused !== undefined) {
                throw new Error(refused);
            }
            return await client.remoteStart(input);
        },
        service: async (id) => await Promise.reject(new Error(`"${id}" is a phone: it has no lock-screen service to set up.`)),
        cardAllows: async (id) => allowsOf(phoneCard(await cards(), id)?.config),
        environments: () => ({ own: HOST_NATIVE_ENVIRONMENT, ownConnections: new Set() }),
        audioRefusal: (id) => `"${id}" ${NO_SENSORS}`,
        cardHears: async () => ({ hearOutput: false, hearMic: false }),
        restsBetween: true,
    };
};

// The link that serves a device, by the kind of card it has: a phone's app, or (every other key) a computer's agent.
export const remoteLinkByCard =
    (cards: PhoneRemoteParts["cards"], computers: RemoteLink, phones: RemoteLink) =>
    async (device: string): Promise<RemoteLink> =>
        phoneCard(await cards(), device) === undefined ? computers : phones;
