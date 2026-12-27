import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { RemoteStartInput, RemoteStartResult } from "@intentic/sandbox-contract/schemas/device-remote";
import { type PhoneFacts, PhoneScopesSchema } from "@intentic/sandbox-contract/schemas/phone";
import { unstubbed } from "@intentic/testing";
import { fakeLink } from "../hosts/remote/remote-access.testing.js";
import type { PhoneClient } from "./phone-peer.js";
import { phoneRemoteLink, type PhoneRemoteParts, remoteLinkByCard } from "./phone-remote.js";

const INPUT: RemoteStartInput = { device: "pixel", uplinkToken: "uplink", mediaKey: "A".repeat(43), iceServers: ["stun:stun.example.test:3478"] };
const STARTED: RemoteStartResult = {
    version: "1.0.0",
    allow: { view: true, control: true, terminal: false },
    monitors: [{ id: "0", name: "Google Pixel 8", x: 0, y: 0, width: 1080, height: 2400, scale: 2.625, primary: true }],
    environments: [],
};

// SAFETY: a phone's card as far as its switches are read; its secrets and dates are no part of this.
const phoneCard = (switches: Partial<ReturnType<typeof PhoneScopesSchema.parse>> = {}): Capability =>
    ({ kind: "phone", id: "pixel", config: { ...PhoneScopesSchema.parse(switches), platform: "android" } }) as Capability;

// A phone asleep until a wake reaches it (`comes`), whose app lists `features`.
const phone = (
    options: { readonly awake?: boolean; readonly comes?: boolean; readonly features?: readonly string[] | undefined; readonly known?: boolean } = {},
) => {
    const asked: RemoteStartInput[] = [];
    const woken: string[] = [];
    let online = options.awake ?? false;
    let known = options.known ?? online;
    const facts = unstubbed<PhoneFacts>("facts", { features: [...(options.features ?? ["remote"])] });
    // SAFETY: the peer's own method is typed with its transport's overloads; this takes and answers what the wire does.
    const client = unstubbed<PhoneClient>("client", {
        remoteStart: (async (input: RemoteStartInput) => {
            asked.push(input);
            return STARTED;
        }) as PhoneClient["remoteStart"],
    });
    const hub: ReturnType<PhoneRemoteParts["hub"]> = {
        online: () => online,
        client: () => (online ? client : undefined),
        offline: (id) => `"${id}" is asleep`,
        state: () => (known ? { online, facts } : { online }),
        whenOnline: async () => online,
    };
    const wake = {
        send: async (id: string) => {
            woken.push(id);
            online = options.comes ?? true;
            known ||= online;
            return true;
        },
    };
    return { asked, woken, link: phoneRemoteLink({ hub: () => hub, wake: () => wake, cards: async () => [phoneCard({ remoteView: "on" })] }) };
};

test("a sleeping phone is no refusal: opening its screen wakes it, then asks it, with no servers for a peer it has not", async () => {
    const { asked, woken, link } = phone();
    expect(link.refusal("pixel")).toBeUndefined();
    expect(await link.start("pixel", INPUT)).toEqual(STARTED);
    expect(woken).toEqual(["pixel"]);
    const { iceServers: _peerless, ...sent } = INPUT;
    expect(asked).toEqual([sent]);
});

test("a phone already here is not woken, and one that does not come is refused in its door's words", async () => {
    const here = phone({ awake: true });
    await here.link.start("pixel", INPUT);
    expect(here.woken).toEqual([]);
    await expect(phone({ comes: false }).link.start("pixel", INPUT)).rejects.toThrow(`"pixel" is asleep`);
});

test("an app from before this is refused, before it is woken once it is known and after it came when it was not", async () => {
    const known = phone({ features: ["touch"], known: true });
    expect(known.link.refusal("pixel")).toContain("too old to show its screen");
    const unknown = phone({ features: ["touch"] });
    expect(unknown.link.refusal("pixel")).toBeUndefined();
    await expect(unknown.link.start("pixel", INPUT)).rejects.toThrow("too old to show its screen");
    expect(unknown.asked).toEqual([]);
});

test("what its card allows is its own two switches, never the agent's", async () => {
    expect(await phone().link.cardAllows("pixel")).toEqual({ view: true, control: false, terminal: false });
    const agents = phoneRemoteLink({
        hub: () => unstubbed("hub", {}),
        wake: () => unstubbed("wake", {}),
        cards: async () => [phoneCard({ screen: "on", control: "on" })],
    });
    expect(await agents.cardAllows("pixel")).toEqual({ view: false, control: false, terminal: false });
});

test("a device is served by its card's kind: a phone by its app, anything else by a computer's agent", async () => {
    const [computers, phones] = [fakeLink(), phone().link];
    const linkOf = remoteLinkByCard(async () => [phoneCard()], computers, phones);
    expect(await linkOf("pixel")).toBe(phones);
    expect(await linkOf("rog")).toBe(computers);
    expect(await linkOf("rog::wsl:archlinux")).toBe(computers);
});
