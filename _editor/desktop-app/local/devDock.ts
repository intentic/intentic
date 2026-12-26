import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { DockApp, DockPress, DockShown, DockState, DockView } from "@intentic/web/local-host";

/* INTENTIC OS'S DOCK STOOD IN FOR ON A DEV SERVER (src-tauri/src/dock.rs): two sandboxes in it, one of which has only its logo
   and no page heard of yet. `?dock=<n>` has the first n of them, and `?over=<x>` a third one carried over it at x. What is
   pressed there is told in the console. */

const query = new URLSearchParams(location.search);
const picture = (hue: number, shape: string): string =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="hsl(${hue} 60% 48%)"/>${shape}</svg>`)}`;
const logo = (hue: number): string => picture(hue, `<circle cx="16" cy="16" r="8" fill="white" fill-opacity=".85"/>`);

const VIEWS: readonly DockView[] = [
    { page: `agents`, label: `Agents`, icon: `robot` },
    { page: `workspace`, label: `Files`, icon: `file-tree` },
    { page: `browsers`, label: `Browsers`, icon: `browsers` },
    { page: `ext/mail`, label: `Mail` },
];
const APPS: readonly DockApp[] = [
    {
        key: `code`,
        name: `VS Code`,
        color: `#2b7ec1`,
        image: picture(205, `<path d="M21 6 9 16l12 10V6Z" fill="white"/>`),
        running: true,
        opens: `screen`,
    },
    { key: `gimp`, name: `GIMP`, color: `#7a6a55`, opens: `tab` },
];
const shown = (id: string, name: string, more: Partial<DockShown>): DockShown => ({
    id,
    name,
    resource: { kind: `sandbox`, id },
    open: false,
    front: false,
    views: [],
    apps: [],
    ...more,
});

let state: DockState = {
    strip: 84,
    resources: [
        shown(`box1`, `Bright Harbor`, { image: logo(0), presence: `working`, open: true, front: true, views: VIEWS, apps: APPS }),
        shown(`box2`, `Quiet Meadow`, { image: logo(67), presence: `awake`, needsYou: 2, open: true, views: VIEWS.slice(0, 3) }),
        shown(`box3`, `Tall Cedar`, { presence: `asleep` }),
    ].slice(0, Number(query.get(`dock`) ?? 2)),
};

const press = (pressed: DockPress): void => {
    console.warn(`dev: pressed in the dock`, JSON.stringify(pressed));
    if (pressed.do === `remove` || pressed.do === `move`) {
        const others = state.resources.filter((one) => one.id !== pressed.resource.id);
        const moved = state.resources.filter((one) => one.id === pressed.resource.id);
        state = { ...state, resources: pressed.do === `move` ? others.toSpliced(pressed.to, 0, ...moved) : others };
        void emit(`desktop://dock`, state);
    }
};

const verbs = (args: InvokeArgs | undefined): Readonly<Record<string, () => unknown>> => ({
    dock_state: () => state,
    dock_drawn: () => {
        const over = query.get(`over`);
        if (over !== null) {
            void emit(`desktop://dock-over`, { id: `box7`, name: `Deep Lake`, image: logo(200), x: Number(over) });
        }
    },
    dock_reach: () => undefined,
    // SAFETY: the dev server's own call, made by src/dock/dockHost.ts with exactly this field.
    dock_press: () => press((args as { press: DockPress }).press),
});

export const installDevDock = (): void => {
    mockWindows(`dock`);
    mockIPC((command, args) => verbs(args)[command]?.(), { shouldMockEvents: true });
};
