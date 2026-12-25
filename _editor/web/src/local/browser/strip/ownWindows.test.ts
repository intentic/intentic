// What a drag off the strip tells the app: every lift and letting go, in order, and of the moves between them only the
// newest there is time for.
import "@intentic/testing/dom";
import type { LocalBrowserCarry } from "../../../app/environments/localHost";
import { stripCarrier } from "./ownWindows";

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- the steps answer one another
        await Promise.resolve();
    }
};

it(`sends one step at a time, and skips a move another has overtaken`, async () => {
    const sent: LocalBrowserCarry[] = [];
    const answers: (() => void)[] = [];
    const carrier = stripCarrier(
        (step) => {
            sent.push(step);
            return new Promise((resolve) => answers.push(resolve));
        },
        (id) => ({ tab: Number(id) }),
        (id, to) => Number(id) * 10 + to,
    );
    carrier.lift(`3`, { x: 10, y: 90 }, { x: 4, y: 5 });
    carrier.move({ x: 11, y: 91 }, false);
    carrier.move({ x: 12, y: 92 }, false);
    carrier.move({ x: 13, y: 20 }, true);
    carrier.drop({ to: 2 });
    expect(sent.map((step) => step.do)).toEqual([`lift`]);
    while (answers.length > 0) {
        answers.shift()?.();
        // oxlint-disable-next-line no-await-in-loop -- as above
        await settle();
    }
    const viewport = window.innerWidth;
    expect(sent).toEqual([
        { do: `lift`, thing: { tab: 3 }, at: { x: 10, y: 90, viewport }, grip: [132, 5] },
        { do: `move`, at: { x: 13, y: 20, viewport }, over: true },
        { do: `drop`, to: 32 },
    ]);
});

it(`goes on after a step the app would not take, and lets go off the strip at no place of it`, async () => {
    const warned = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
    const sent: string[] = [];
    const carrier = stripCarrier(
        async (step) => {
            sent.push(step.do === `drop` && step.to === undefined ? `drop off` : step.do);
            if (step.do === `lift`) {
                throw new Error(`no such tab`);
            }
        },
        (id) => ({ sandbox: id }),
        (_id, to) => to,
    );
    carrier.lift(`shop`, { x: 0, y: 0 }, { x: 0, y: 0 });
    carrier.drop(undefined);
    await settle();
    expect(sent).toEqual([`lift`, `drop off`]);
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
});
