import { page } from "@intentic/sandbox-contract/app-routes";
import type { BrowserSession } from "@intentic/sandbox-contract/schemas/terminal";
import { browsersChip, portsChip, terminalChip } from "./runtimeChips";

// The rules behind the rail's tool tiles: the terminal and Browsers always there, counted while something is live; the
// standing states (ports, a tunnel) there only while they hold.

const browser = (overrides: Partial<BrowserSession> = {}): BrowserSession => ({
    name: `b1`,
    label: `example.com`,
    server: `web`,
    running: true,
    activityAt: 1,
    pages: [],
    ...overrides,
});

describe(`the terminal's chip`, () => {
    it(`is busy while a push runs off screen, and names it on the hover card beside the live sessions`, () => {
        const chip = terminalChip({ count: 1, summary: `1 shell`, quiet: [{ label: `Pushing`, value: `intentic` }], open: false, keys: undefined });
        expect([chip.busy, chip.count]).toEqual([true, 1]);
        expect(chip.tip?.rows).toEqual([
            { label: `Running`, value: `1 shell` },
            { label: `Pushing`, value: `intentic` },
        ]);
        expect(chip.aria).toBe(`Terminal, 1 shell, Pushing intentic`);
        // A push alone: no session is counted, but the tile is still busy.
        const alone = terminalChip({ count: 0, summary: undefined, quiet: [{ label: `Pushing`, value: `intentic` }], open: false, keys: undefined });
        expect([alone.busy, alone.count]).toEqual([true, undefined]);
    });
});

const facts = (overrides: Partial<Parameters<typeof browsersChip>[0]> = {}): Parameters<typeof browsersChip>[0] => ({
    sessions: [],
    apps: 0,
    appsOpen: 0,
    desktopWindows: 0,
    appsLabel: `Apps`,
    here: false,
    ...overrides,
});

describe(`the browsers' chip`, () => {
    it(`counts an app only while a tab shows it, and stays, uncounted, while its server answers with the tab closed`, () => {
        const closed = browsersChip(facts({ apps: 1, appsOpen: 0 }));
        expect(closed).toMatchObject({ to: page.browsers(undefined, { query: { preview: `1` } }) });
        expect(closed.count).toBeUndefined();
        expect(closed.tip?.rows).toEqual([{ label: `Apps`, value: `1 running` }]);
        expect(browsersChip(facts({ apps: 2, appsOpen: 1, sessions: [browser()] })).count).toBe(2);
    });

    it(`ignores browsers that have closed: the daemon's record of them is the Browsers page's`, () => {
        expect(browsersChip(facts({ sessions: [browser({ running: false, finishedAt: 2 })] })).count).toBeUndefined();
        expect(browsersChip(facts({ sessions: [browser({ running: false, finishedAt: 2 })], here: true }))).toMatchObject({ active: true });
    });

    it(`opens the one kind that is live by name, since a bare /browsers reopens whatever tab was in front`, () => {
        expect(browsersChip(facts({ apps: 2, appsOpen: 2 }))).toMatchObject({ to: page.browsers(undefined, { query: { preview: `1` } }), count: 2 });
        expect(browsersChip(facts({ desktopWindows: 3 }))).toMatchObject({ to: page.browsers(`desktop`), count: 3 });
        expect(browsersChip(facts({ sessions: [browser(), browser({ name: `b2` }), browser({ name: `b3`, running: false })] }))).toMatchObject({
            count: 2,
            to: page.browsers(browser().name),
        });
    });
});

describe(`the standing states`, () => {
    it(`warns while a port answers the internet, naming one and counting several`, () => {
        expect(portsChip({ ports: [], here: false })).toBeUndefined();
        expect(portsChip({ ports: [3000], here: false })).toMatchObject({
            label: `Port 3000 public`,
            tone: `warning`,
            to: page.sandboxSettings(`ports`),
        });
        expect(portsChip({ ports: [3000, 5173], here: false })).toMatchObject({ label: `2 ports public`, aria: `Publicly reachable: 3000, 5173` });
    });
});
