import { keptOnClose } from "./addSandboxKept";

// Closing the dialog on a phone or a guest's window mid-way: what still goes by itself is kept (and shown again when the
// dialog is opened again), and what needs nothing more goes with the dialog, so the next ask is a fresh form.

const at = { busy: false, started: undefined, opened: false, claimed: false, failed: false } as const;

it(`keeps a press still in the air, and every run that goes on by itself`, () => {
    expect(keptOnClose({ ...at, busy: true })).toBe(true);
    for (const started of [`here`, `machine`, `hosted`, `attach`] as const) {
        expect({ started, kept: keptOnClose({ ...at, started }) }).toEqual({ started, kept: true });
    }
    expect(keptOnClose({ ...at, started: `command`, claimed: true })).toBe(true);
});

it(`lets go of a form, a refusal, a failed run, a command nobody ran and a sandbox already open`, () => {
    expect(keptOnClose(at)).toBe(false);
    expect(keptOnClose({ ...at, started: `machine`, failed: true })).toBe(false);
    expect(keptOnClose({ ...at, started: `command` })).toBe(false);
    expect(keptOnClose({ ...at, started: `hosted`, opened: true })).toBe(false);
});
