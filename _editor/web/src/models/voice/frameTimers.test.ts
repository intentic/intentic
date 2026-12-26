import { createFrameTimers } from "./frameTimers";

// A browser holds a background tab's timers back by up to a minute; the microphone's frames carry the clock there.
test(`what is due runs on the next frame, in the order it was due, once, though the browser's own timers never came`, () => {
    let clock = 0;
    const timers = createFrameTimers(() => clock);
    const ran: string[] = [];
    timers.after(60_000, () => ran.push(`later`));
    timers.after(50_000, () => ran.push(`sooner`));
    const off = timers.after(50_000, () => ran.push(`called off`));
    off();
    clock = 49_999;
    timers.tick();
    expect(ran).toEqual([]);
    clock = 60_000;
    timers.tick();
    timers.tick();
    expect(ran).toEqual([`sooner`, `later`]);
});
