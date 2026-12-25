import type { WindowInfo } from "@intentic/desktop-automation";
import { answerConfirm } from "./probe.js";

const confirmation: WindowInfo = {
    id: `1234`,
    title: `Set up a sandbox on this device?`,
    app: `intentic-desktop`,
    focused: false,
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    pid: 5678,
};

const SLOW = `"powershell.exe" did not answer within 15s and was stopped.`;

interface Machine {
    /** The click that closes the dialog; none when it never does, 0 when it is not there at all. */
    readonly closesOn?: number;
    /** How many of the first listings, and of the first clicks, fail. */
    readonly slowListings?: number;
    readonly failedClicks?: number;
    /** The click lands, and its PowerShell then times out. */
    readonly lostAnswer?: boolean;
}

const answered = async ({ closesOn = Infinity, slowListings = 0, failedClicks = 0, lostAnswer = false }: Machine) => {
    let [clock, listings, attempts] = [0, 0, 0];
    const clicks: WindowInfo[] = [];
    const refusal = await answerConfirm(`intentic-desktop`, `Set up a sandbox`, {
        showing: async () => {
            listings += 1;
            if (listings <= slowListings) {
                throw new Error(SLOW);
            }
            return clicks.length >= closesOn ? undefined : confirmation;
        },
        click: async (window) => {
            attempts += 1;
            if (attempts <= failedClicks) {
                throw new Error(`Window ${window.id} has no enabled "Set up" button.`);
            }
            clicks.push(window);
            if (lostAnswer) {
                throw new Error(SLOW);
            }
        },
        sleep: async (ms) => void (clock += ms),
        now: () => clock,
    });
    return { refusal, clicks };
};

test.each([
    [`the first click closes it`, { closesOn: 1 }, 1],
    [`it stays open after the first click`, { closesOn: 2 }, 2],
    [`a click fails`, { closesOn: 1, failedClicks: 1 }, 1],
    [`it closes before the click is acknowledged`, { closesOn: 1, lostAnswer: true }, 1],
    // Run 37292817794: every listing for about two minutes after the cold launch was killed at 15s.
    [`the desktop's first listings are killed`, { closesOn: 1, slowListings: 8 }, 1],
] as const)(`the dialog is answered when %s`, async (_what, machine, clicks) => {
    expect(await answered(machine)).toEqual({ refusal: undefined, clicks: Array.from({ length: clicks }, () => confirmation) });
});

test.each([
    [`never closes`, {}, `"Set up a sandbox" was still up after 3 clicks on "Set up"`, 3],
    [`refuses every click`, { failedClicks: Infinity }, `Window 1234 has no enabled "Set up" button.`, 0],
    [`is never there`, { closesOn: 0 }, `no window of intentic-desktop's is showing "Set up a sandbox" any more`, 0],
    [`is on a desktop that never answers`, { slowListings: Infinity }, SLOW, 0],
] as const)(`a dialog that %s is a refusal in the machine's own words`, async (_what, machine, refusal, clicks) => {
    const answer = await answered(machine);
    expect([answer.refusal, answer.clicks.length]).toEqual([refusal, clicks]);
});
