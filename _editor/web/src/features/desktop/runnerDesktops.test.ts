import type { SystemDesktop } from "@intentic/sandbox-contract/schemas/terminal";
import { desktopsSummary } from "./desktopQuery";
import { deskWindowOf } from "./runnerDesktops";

const STATE: SystemDesktop = {
    running: true,
    display: `:99`,
    windows: 1,
    list: [{ id: `0x1`, title: `Game`, app: `godot`, focused: true }],
    runners: [{ runner: `rog`, state: { running: true, display: `:1`, windows: 2, list: [{ id: `0x2`, title: ``, app: `Blender`, focused: false }] } }],
};

it("finds a window only on the desktop it is on", () => {
    expect([deskWindowOf(STATE, `0x2`, `rog`)?.app, deskWindowOf(STATE, `0x2`)?.app, deskWindowOf(STATE, `0x1`)?.app]).toEqual([`Blender`, undefined, `godot`]);
});

it("counts every desktop's windows for the rail, and opens the busiest", () => {
    expect(desktopsSummary(STATE)).toEqual({ windows: 3, tab: `desktop:rog` });
    expect(desktopsSummary({ running: false })).toEqual({ windows: undefined, tab: `desktop` });
});
