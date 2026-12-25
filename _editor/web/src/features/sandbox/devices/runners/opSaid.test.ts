import { switchSaid, verdictSaid } from "./opSaid";

// Exit 0, and nothing resumed: the success sentence would be a lie, so the machine's verdict is the line.
it(`says the machine's own verdict when it had nothing to do`, () => {
    const idle = `intentic: resuming file sync…\nintentic: No file-sync session is running for work-abc, so nothing was resumed. Syncing starts when the sandbox answers again.`;
    expect(switchSaid(`File syncing resumed.`, idle)).toEqual({
        message: `No file-sync session is running for work-abc, so nothing was resumed. Syncing starts when the sandbox answers again.`,
        detail: idle,
        idle: true,
    });
    expect(switchSaid(`File syncing paused.`, `intentic: This enrollment only mirrors ports, so there is no file sync to pause.`).idle).toBe(true);
});

// Some sessions idle, the rest acted: a note about the idle ones, then the verdict that it worked.
it(`reads the last verdict, not a note about some sessions, as the outcome`, () => {
    const partial = `intentic: resuming file sync…\nintentic: No file-sync session to resume for work-abc:/x.\nintentic: Resumed file sync for work-abc:/y.`;
    expect(switchSaid(`File syncing resumed.`, partial)).toEqual({ message: `File syncing resumed.`, detail: partial });
});

it(`takes a container verb's first line as its verdict`, () => {
    expect(verdictSaid(`Stopped sandbox-1.\nlater  start it   ic sandbox start sandbox-1`)).toEqual({
        message: `Stopped sandbox-1.`,
        detail: `Stopped sandbox-1.\nlater  start it   ic sandbox start sandbox-1`,
    });
    expect(verdictSaid(`  Stopped sandbox-1.  `)).toEqual({ message: `Stopped sandbox-1.` });
});
