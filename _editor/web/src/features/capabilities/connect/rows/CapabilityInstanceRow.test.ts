// WhatsApp's link-a-device code: the one thing on this row read off screen and typed elsewhere.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEVICE_AWAY_DETAIL } from "@intentic/sandbox-contract/schemas/hosts";
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { ConnectionState } from "../../../../models/capabilities/connections";
import { mounting } from "../../../../testing/mounting";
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

const mount = mounting();
const render = (status: CapabilitySummary[`status`], work?: RowWork): string =>
    mount(
        CapabilityInstanceRow,
        {
            entry: ENTRY,
            instance: { id: ENTRY.id, kind: ENTRY.kind, status, config: {} },
            state: STATE,
            mark: { icon: `terminal` },
            facts: `+49 151 12345678`,
            open: false,
            work,
        },
        { plugins: [(app) => app.use(PrimeVue)] },
    ).innerHTML;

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

it(`answers no press while it is being taken away`, () => {
    expect(render({ state: `pending`, detail: `the token was refused` }, { kind: `remove`, words: `Removing…` })).toMatch(/<div[^>]*\binert\b/u);
});

// A computer that is away said so three times: its dot, its badge, and the daemon's sentence in a strip under the row.
it(`says a computer is offline once, beside its own system's mark`, () => {
    const el = mount(
        CapabilityInstanceRow,
        {
            entry: { id: `windows`, kind: `device`, name: `Windows PC`, fields: [] } as unknown as CapabilityCatalogEntry,
            instance: { id: `rog`, kind: `device`, status: { state: `pending`, detail: DEVICE_AWAY_DETAIL }, config: {} },
            state: { label: `offline`, tone: `neutral`, rank: 2 } satisfies ConnectionState,
            mark: { icon: `windows`, says: `Windows 11 Home` },
            facts: ``,
            open: false,
        },
        { plugins: [(app) => app.use(PrimeVue)] },
    );
    expect(el.textContent).toContain(`Offline`);
    expect(el.textContent).not.toContain(DEVICE_AWAY_DETAIL);
    expect(el.textContent).toContain(`Reconnect`);
    expect(el.querySelector(`[role="img"]`)?.getAttribute(`aria-label`)).toBe(`Windows 11 Home, Offline`);
});
