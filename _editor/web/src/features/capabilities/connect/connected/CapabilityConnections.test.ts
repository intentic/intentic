// What a connection's tile says at a glance in the Connected slice: what tells it apart, its state in words only where
// it is not fine, and in Needs attention a signal of a few words with the code to type.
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

const tileOf = (row: CapabilityConnection, attention = false, icons?: ReadonlyMap<string, string>) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const opened: string[][] = [];
    const app = createApp({
        render: () =>
            h(CapabilityConnections, {
                groups: [{ label: `Servers`, attention, rows: [row] }],
                icons,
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
    expect(dot).toBe(`Ready`);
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

it(`signals what is left in a few words where one needs attention, never the daemon's sentence`, () => {
    const waiting = connection({ state: `needs sign-in`, tone: `warning`, note: `log in to connect your account, or ask the agent`, tell: `brand2` });
    expect(tileOf(waiting, true).text).toBe(`opsNeeds sign-in · brand2`);
    expect(tileOf({ ...waiting, tell: undefined }, true).text).toBe(`opsNeeds sign-in`);
});

it(`shows the code to type before anything else that tells it apart`, () => {
    const pairing = connection({ state: `needs setup`, tone: `warning`, note: `Type this code on the phone.`, tell: `ops`, code: `ABCD-1234` });
    expect(tileOf(pairing, true).text).toBe(`opsNeeds setup · ABCD-1234`);
});

it(`wears its site's icon where it has one, and its tile's glyph otherwise`, () => {
    const icon = `data:image/png;base64,AAAA`;
    expect(
        tileOf(connection({}), true, new Map([[`ops`, icon]]))
            .button.querySelector(`img`)
            ?.getAttribute(`src`),
    ).toBe(icon);
    expect(tileOf(connection({}), true, new Map([[`other`, icon]])).button.querySelector(`img`)).toBeNull();
});

it(`opens the connection it draws`, () => {
    const { button, opened } = tileOf(connection({}));
    button.click();
    expect(opened).toEqual([[`ssh`, `ops`]]);
});
