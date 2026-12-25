// The computer a sandbox runs on would sleep through work booked on it. The card offers a yes only for what a yes would
// change, and a Windows Update restart is answered by a yes of its own.
import "@intentic/testing/dom";
import type { HostPowerFinding } from "@intentic/sandbox-contract/schemas/host-power";
import type { HostPowerNeed } from "@intentic/sandbox-contract/schemas/needs";
import { waitFor } from "@intentic/testing/bun";
import { needCards } from "../../testing/needCard";

const { steps, answer, draw } = needCards();
jest.doMock(`../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
const { default: NeedHostPowerBody } = await import("./NeedHostPowerBody.vue");

const DUE = Date.now() + 2 * 24 * 3_600_000;
const SLEEPS: HostPowerFinding = { id: `sleep-idle`, power: `ac`, afterSeconds: 5 * 3600, fixable: true, text: `Sleeps after 5 hours.` };
const RESTART: HostPowerFinding = {
    id: `update-restart`,
    window: { fromHour: 2, toHour: 8 },
    fixable: false,
    text: `Windows Update may restart it.`,
    offers: [`update-pause`, `before-sign-in`],
    comesBack: `sign-in`,
};
const { offers: _offers, ...OLDER } = RESTART;
const card = (findings: HostPowerFinding[], extra: Partial<HostPowerNeed> = {}): HTMLElement =>
    draw(NeedHostPowerBody, { kind: `host-power`, device: `rog`, findings, dueAt: DUE, utcOffsetMinutes: 60, ...extra });
const yeses = (el: HTMLElement): string[] => [...el.querySelectorAll(`button`)].map((button) => button.dataset[`powerRemedy`] ?? `changes`);

it.each<[string, HostPowerFinding[], string[]]>([
    [`settings it can change`, [SLEEPS], [`changes`]],
    [`a restart, the lasting answer first`, [SLEEPS, RESTART], [`before-sign-in`, `update-pause`]],
    [`a restart the PC comes back from by itself`, [{ ...RESTART, comesBack: `boot`, offers: [`update-pause`] }], []],
    [`a restart paused past the work`, [{ ...RESTART, pausedUntil: DUE + 3_600_000 }], []],
    [`a restart an older agent offers nothing for`, [OLDER], []],
])(`offers a yes for %s`, (_name, findings, offered) => {
    expect(yeses(card(findings))).toEqual(offered);
});

it(`offers no pause where the card cannot say until when`, () => {
    expect(yeses(card([RESTART], { utcOffsetMinutes: undefined }))).toEqual([`before-sign-in`]);
});

it(`answers with the remedy pressed`, async () => {
    card([RESTART]).querySelector<HTMLButtonElement>(`[data-power-remedy="update-pause"]`)?.click();
    await waitFor(() => expect(steps).toEqual([{ kind: `approve`, remedy: `update-pause` }]));
});
