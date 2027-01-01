import { registerDesktopCatalog } from "../i18n";
import { type NewScreenStage, type NewScreenTold, newScreenView } from "./newScreen";

await registerDesktopCatalog();

const told = (stage: NewScreenStage, there = false, model: string | null = `Panasonic-TV`): NewScreenTold => ({
    stage,
    there,
    own: { width: 3840, height: 2160, refresh: 60 },
    leftMs: 30_000,
    screen: {
        name: `HDMI-A-1`,
        make: null,
        model,
        enabled: true,
        current: { width: 3840, height: 2160, refresh: 29.97 },
        modes: [],
        scale: 2,
        unseen: true,
    },
});

it(`asks on the screen itself whether this is seen, where nobody who reads it would say no, and elsewhere about the screen by name`, () => {
    expect(newScreenView(told(`asks`, true))).toEqual({ title: `Do you see this?`, buttons: [{ answer: `yes`, label: `Yes` }] });
    const elsewhere = newScreenView(told(`asks`));
    expect(elsewhere.title).toBe(`Do you see a picture on Panasonic-TV?`);
    expect(elsewhere.buttons.map((button) => button.answer)).toEqual([`no`, `yes`]);
    expect(newScreenView(told(`asks`, false, null)).title).toBe(`Do you see a picture on the new screen?`);
});

it(`says what to look at where nothing helped, and at less than its own what the screen stays at`, () => {
    expect(newScreenView(told(`nothing`)).hint).toBe(`Is it on, and set to this input? If so, try another cable or port.`);
    const kept = newScreenView(told(`kept`));
    expect(kept.title).toBe(`This screen stays at 3840\u00a0×\u00a02160, 29.97\u00a0Hz`);
    expect(kept.buttons).toEqual([
        { answer: `again`, label: `Try 3840\u00a0×\u00a02160, 60\u00a0Hz` },
        { answer: `done`, label: `Done` },
    ]);
});
