// What a connection's tile says at a glance in the Connected slice: what tells it apart, its state in words only where
// it is not fine, and in Needs attention the reason with the code to type.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { createApp, h } from "vue";
import { IconStub } from "@intentic/ui/testing";
import CapabilityConnections, { type CapabilityConnection } from "./CapabilityConnections.vue";

const connection = (over: Partial<CapabilityConnection>): CapabilityConnection => ({
    title: `ops`,
    tile: `SSH`,
    about: `Operate a remote machine over SSH.`,
    entryId: `ssh`,
    id: `ops`,
    icon: `server`,
    detail: `ops.acme.dev`,
    state: `ready`,
    tone: `success`,
    ...over,
});

const mounted: (() => void)[] = [];
afterEach(() => {
    for (const unmount of mounted.splice(0)) {
        unmount();
    }
});

const tileOf = (row: CapabilityConnection, attention = false) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const opened: string[][] = [];
    const app = createApp({
        render: () =>
            h(CapabilityConnections, {
                groups: [{ label: `Servers`, attention, rows: [row] }],
                onOpen: (entryId: string, id: string) => opened.push([entryId, id]),
            }),
    });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    mounted.push(() => {
        app.unmount();
        el.remove();
    });
    const button = el.querySelector(`button`)!;
    return {
        button,
        opened,
        text: button.textContent.replaceAll(/\s+/g, ` `).trim(),
        dot: button.querySelector(`[role="img"][aria-label]`)?.getAttribute(`aria-label`),
    };
};

it(`names a working connection by what tells it apart, its state a dot alone`, () => {
    const { text, dot } = tileOf(connection({ detail: `https://ops.acme.dev · deploy` }));
    expect(text).toContain(`SSH · ops.acme.dev · deploy`);
    expect(text).not.toContain(`eady`);
    expect(dot).toBe(`ready`);
});

it(`says what its kind does where the connection has nothing of its own to say`, () => {
    expect(tileOf(connection({ title: `Docker`, tile: undefined, detail: ``, about: `Run containers.` })).text).toContain(`Run containers.`);
});

it(`says first that a connection is off or asleep, and what a machine that only syncs cannot do`, () => {
    expect(tileOf(connection({ state: `offline`, tone: `neutral` })).text).toContain(`Offline · SSH · ops.acme.dev`);
    expect(tileOf(connection({ tile: `Windows PC`, detail: `Windows`, note: `no command access` })).text).toContain(
        `Windows PC · no command access · Windows`,
    );
});

it(`gives the reason and the code where one needs attention, not what its kind does`, () => {
    const row = connection({
        tile: undefined,
        detail: ``,
        state: `needs setup`,
        tone: `warning`,
        note: `type this code on the phone`,
        code: `ABCD-1234`,
    });
    const { text } = tileOf(row, true);
    expect(text).toContain(`Needs setup`);
    expect(text).toContain(`ABCD-1234`);
    expect(text).toContain(`type this code on the phone`);
    expect(text).not.toContain(`Operate a remote machine`);
});

it(`opens the connection it draws`, () => {
    const { button, opened } = tileOf(connection({}));
    button.click();
    expect(opened).toEqual([[`ssh`, `ops`]]);
});
