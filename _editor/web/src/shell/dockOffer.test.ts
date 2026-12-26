// What a sandbox's page says it has for Intentic OS's dock.
import "@intentic/testing/dom";
import type { InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { offerToDock, onDocked, onDockOpen } from "../app/environments/presence/intenticDock";
import { dockOpensOf, offeredViewsOf } from "./dockOffer";

it(`has the rail's tiles as its views, by their page below the sandbox, each once`, () => {
    expect(
        offeredViewsOf([
            { id: `agents`, to: `/s/box1/agents`, label: `Agents`, icon: `robot` },
            { id: `mail`, to: `/s/box1/ext/mail/main`, label: `Mail` },
            { id: `again`, to: `/agents`, label: `Agents` },
        ]),
    ).toEqual([
        { page: `agents`, label: `Agents`, icon: `robot` },
        { page: `ext/mail/main`, label: `Mail` },
    ]);
});

it(`opens an app on the screen only for a reader at the sandbox's own computer`, () => {
    // SAFETY: where it opens is all the rule reads.
    const app = (opens: InstalledApp[`opens`]): InstalledApp => ({ opens }) as InstalledApp;
    expect(dockOpensOf(app(`screen`), true)).toBe(`screen`);
    expect(dockOpensOf(app(`screen`), false)).toBe(`desktop`);
    expect(dockOpensOf(app(`browsers`), false)).toBe(`tab`);
});

describe(`with the app`, () => {
    it(`says nothing on a screen with no dock`, () => {
        const before = location.href;
        offerToDock(`box1`, { views: [] });
        expect(location.href).toBe(before);
    });

    it(`hears which sandboxes are in it, and which app was pressed there, and nothing it cannot read`, () => {
        const docked: (readonly string[])[] = [];
        const opened: string[] = [];
        const stops = [onDocked((ids) => docked.push(ids)), onDockOpen((key) => opened.push(key))];
        const tell = (name: string, detail: unknown): void => void window.dispatchEvent(new CustomEvent(name, { detail }));
        tell(`intentic-docked`, [`box1`, 4]);
        tell(`intentic-docked`, `box1`);
        tell(`intentic-dock-open`, { key: `code` });
        tell(`intentic-dock-open`, null);
        stops.forEach((stop) => stop());
        tell(`intentic-dock-open`, { key: `late` });
        expect(docked).toEqual([[`box1`]]);
        expect(opened).toEqual([`code`]);
    });
});
