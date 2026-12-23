// WhatsApp's link-a-device code: the one thing on this row read off screen and typed elsewhere, pinned here since
// it previously had nowhere to render. And a computer's row: what the agent may do there, read closed, a press asked of
// the reader only when something is broken, and its own verbs inside it once it opens.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { createApp, h } from "vue";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type CapabilityCatalogEntry, contributionEntry } from "@intentic/capability-catalog";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { ConnectionState } from "../../../../models/capabilities/connections";
import type { HubRowView } from "../../../../models/hub/connectionHub";
import type { NoticeModel } from "@intentic/ui";
import { IconStub } from "@intentic/ui/testing";
import type { RowWork } from "../../connectionActions";

// Row reaches a router only through the rebuild hand-off, which none of these cases takes.
jest.doMock(`vue-router`, () => ({
    useRouter: () => ({ push: () => undefined }),
    RouterLink: { template: `<a><slot /></a>` },
    // A computer's access form reads the address for a search landing (parts/sandbox/detailLevel.ts).
    routeLocationKey: Symbol(`route`),
}));

const { default: CapabilityInstanceRow } = await import("./CapabilityInstanceRow.vue");

const ENTRY = { id: `whatsapp`, kind: `cli`, name: `WhatsApp`, logo: `whatsapp` } as unknown as CapabilityCatalogEntry;
const STATE: ConnectionState = { label: `needs setup`, tone: `warning`, rank: 1 };

const render = (
    status: CapabilitySummary[`status`],
    state: ConnectionState = STATE,
    {
        entry = ENTRY,
        config = {},
        hub,
        peer,
        open = false,
        ...said
    }: { entry?: CapabilityCatalogEntry; config?: CapabilitySummary[`config`]; hub?: HubRowView; peer?: HostSummary; open?: boolean; work?: RowWork; landed?: string; trouble?: NoticeModel } = {},
): string => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const instance = { id: entry.id, kind: entry.kind, status, config } as unknown as CapabilitySummary;
    const app = createApp({
        render: () =>
            h(CapabilityInstanceRow, { entry, instance, state, facts: `+49 151 12345678`, hub, peer, open, ...said }, { default: () => h(`p`, `the settings form`) }),
    });
    app.use(PrimeVue);
    // Globally registered in the real app; a bare span is enough for these assertions.
    app.component(`Icon`, IconStub);
    app.mount(el);
    const html = el.innerHTML;
    app.unmount();
    el.remove();
    return html;
};

it("sets the pairing code out where it can be read and copied, with the phone's own steps under it", () => {
    const detail = `Type this code on the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead.`;
    const html = render({
        state: `pending`,
        detail,
        code: `ABCDEFGH`,
    });
    expect(html).toContain(`ABCDEFGH`);
    expect(html).toContain(detail);
    // Wide tracking is what makes eight characters transcribable by hand, so it's asserted directly.
    expect(html).toContain(`tracking-[0.3em]`);
});

it("says what it is waiting for before any code exists: the seconds that used to read as connected", () => {
    const waiting = `waiting for WhatsApp to issue a pairing code…`;
    const withCode = render({
        state: `pending`,
        detail: `Type this code on the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead.`,
        code: `ABCDEFGH`,
    });
    const html = render({ state: `pending`, detail: waiting });
    expect(html).toContain(waiting);
    expect(html).not.toContain(`ABCDEFGH`);
    expect(html).not.toBe(withCode);
});

it("carries WhatsApp's own refusal rather than a green badge", () => {
    const refusal = `WhatsApp refused that number: Not a WhatsApp account`;
    const html = render({ state: `pending`, detail: refusal });
    expect(html).toContain(refusal);
    expect(html).not.toContain(`tracking-[0.3em]`);
});

it("a connected row keeps its one line: nothing outstanding, nothing to show", () => {
    const html = render({ state: `active` }, { label: `ready`, tone: `success`, rank: 3 });
    expect(html).not.toContain(`tracking-[0.3em]`);
    expect(html).toContain(`+49 151 12345678`);
});

// Discord's invite: a step on the service's own site the manifest declares, built from what the connection holds.
it("offers the card's own link on a connected row once the connection holds what it is built from", () => {
    const connected: ConnectionState = { label: `connected`, tone: `success`, rank: 3 };
    const discord: CapabilityCatalogEntry = {
        ...ENTRY,
        id: `discord`,
        links: [{ label: `Add to your server`, url: `https://discord.com/oauth2/authorize?client_id=\${applicationId:uri}&scope=bot` }],
    };

    const html = render({ state: `active` }, connected, { entry: discord, config: { applicationId: `80351110224678912` } });

    expect(html).toContain(`href="https://discord.com/oauth2/authorize?client_id=80351110224678912&amp;scope=bot"`);
    expect(html).toContain(`Add to your server`);
    expect(render({ state: `active` }, connected, { entry: discord })).not.toContain(`Add to your server`);
});

// The connections hub: where the owner's computer keeps this connection is said quietly beside its name, and a row the
// hub has never held says nothing about it.
it("says where the hub keeps a connection, and says nothing of one it never held", () => {
    const connected: ConnectionState = { label: `connected`, tone: `success`, rank: 3 };

    expect(render({ state: `active` }, connected, { hub: { saveTo: [`rog`], note: `Saved to rog`, busy: false } })).toContain(`Saved to rog`);
    expect(render({ state: `active` }, connected, { hub: { saveTo: [], note: `From your computer (rog)`, busy: false } })).toContain(`From your computer (rog)`);
    expect(render({ state: `active` }, connected, { hub: { saveTo: [`rog`], note: undefined, busy: false } })).not.toContain(`rog`);
});

// A computer as the devices extension contributes it, holding the switches Full control sets.
const LINUX = contributionEntry({
    id: `linux`,
    kind: `device`,
    catalog: { name: `Linux PC`, category: `devices`, description: `Your Linux PC.` },
    fields: [],
    skill: `skills/linux/SKILL.md`,
});
const FULL = { platform: `linux`, shell: `on`, write: `on`, screen: `on`, control: `on`, sandboxes: `on`, destructive: `on`, admin: `on`, programs: `on` };
const SEEN: HostSummary = { id: `linux`, platform: `linux`, environments: [{ key: `linux`, online: true, lastSeen: 1 }], online: true, lastSeen: 1 };

it("a working computer says what the agent may do there, and asks nothing until it is opened", () => {
    const online: ConnectionState = { label: `online`, tone: `success`, rank: 3 };
    const closed = render({ state: `active` }, online, { entry: LINUX, config: FULL, peer: SEEN });

    expect(closed).toContain(`Full control`);
    // Its state is the dot; the word would only repeat what green already says.
    expect(closed).not.toContain(`>online<`);
    expect(closed).not.toContain(`Reconnect`);
    expect(closed).not.toContain(`the settings form`);

    // Open, its settings come first and its verbs after them, Reconnect among them, Remove apart.
    const opened = render({ state: `active` }, online, { entry: LINUX, config: FULL, peer: SEEN, open: true });
    expect(opened.indexOf(`the settings form`)).toBeLessThan(opened.indexOf(`Reconnect`));
    for (const verb of [`Reconnect`, `Revoke access`, `Rename…`, `Remove`]) {
        expect(opened).toContain(verb);
    }
});

it("a broken computer says so beside its name and offers the fix on the row itself", () => {
    const offline: ConnectionState = { label: `offline`, tone: `danger`, rank: 0 };
    const html = render({ state: `active` }, offline, { entry: LINUX, config: { ...FULL, write: `off` }, peer: { ...SEEN, online: false } });

    expect(html).toContain(`offline`);
    expect(html).toContain(`Reconnect`);
    // Switches no posture spells read as what they are rather than the nearest name.
    expect(html).toContain(`Custom access`);
});

describe(`a row something is being done to`, () => {
    const broken: CapabilitySummary[`status`] = { state: `pending`, detail: `the token was refused` };

    it(`says what is happening in place of the state it was in, and offers nothing meanwhile`, () => {
        const html = render(broken, STATE, { open: true, work: { kind: `save`, words: `Saving…` }, landed: `Saved` });
        expect(html).toContain(`Saving…`);
        expect(html).toContain(`aria-busy="true"`);
        // What it waited on before the save, which the save may have just settled.
        expect(html).not.toContain(`the token was refused`);
        expect(html).not.toContain(`Saved`);
        expect(html).not.toContain(`inert`);
    });

    it(`answers no press while it is being taken away`, () => {
        expect(render(broken, STATE, { work: { kind: `remove`, words: `Removing…` } })).toMatch(/<div[^>]*\binert\b/u);
    });

    it(`says how it ended beside its name, and why it is still here`, () => {
        const ready: ConnectionState = { label: `ready`, tone: `success`, rank: 3 };
        expect(render({ state: `active` }, ready, { landed: `Connected as acme` })).toContain(`Connected as acme`);
        expect(render({ state: `active` }, ready, { trouble: { tone: `danger`, title: `Couldn't remove github` } })).toContain(`Couldn't remove github`);
    });
});
