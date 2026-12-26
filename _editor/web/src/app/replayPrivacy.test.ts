import "@intentic/testing/dom";
import { registerCatalog } from "@intentic/ui/i18n";
import { NO_PRODUCT_WORDS } from "./analyticsEvents/productWords";
import { attributeMask, replayPrivacy } from "./replayPrivacy";

// The interface's own wording, as a real catalog registers it: what an attribute may keep. The text rules have their own
// suite (replayText.test.ts).
await registerCatalog({
    namespace: `probe`,
    base: { save: `Save` },
    load: () => Promise.reject(new Error(`unused`)),
});

// What a masked value must look like: not one character of it left, whatever it was.
const blank = (value: string): string => value.replace(/\S/g, `*`);
const mask = attributeMask({ ...NO_PRODUCT_WORDS, place: (id) => id === `approvals` });

it.each([
    // Words a screen reader or tooltip speaks: ours only.
    [`title`, `Save`],
    [`ARIA-LABEL`, `Save`],
    // Styling hooks, without which icons and colours would not replay.
    [`href`, `#glyph`],
    [`data-tone`, `warn`],
    [`data-p`, `small text`],
    [`data-mprt`, `3`],
    [`id`, `ws-viewer-context-main`],
    [`class`, `flex gap-2`],
    // Where a click was: the shell's own regions and the product's own places.
    [`data-area`, `chat`],
    [`data-tile`, `approvals`],
])(`keeps %s="%s"`, (name, value) => {
    expect(mask(name, value)).toBe(value);
});

it.each([
    [`aria-label`, `Grace Hopper`],
    [`alt`, `screenshot of the invoice`],
    [`href`, `/workspace/web/src/a.ts`],
    [`src`, `blob:https://app.intentic.dev/1234`],
    // One lowercase word each, so only being named keeps them out.
    [`data-drop-dir`, `api`],
    [`data-chat-tab`, `cnv`],
    [`data-file`, `readme`],
    [`aria-labelledby`, `row_4f9`],
    [`data-row`, `src/a.ts`],
    [`data-row`, `Checkout`],
    [`value`, `/tmp/a b`],
    [`data-area`, `invoices`],
])(`stars out %s="%s"`, (name, value) => {
    expect(mask(name, value)).toBe(blank(value));
});

it(`keeps a stylesheet's address but no picture's, and calls an extension's tile only that`, () => {
    expect(mask(`href`, `/assets/app.css`, document.createElement(`link`))).toBe(`/assets/app.css`);
    expect(mask(`style`, `background: url("blob:x/1") center; color: red`)).toBe(`background: url() center; color: red`);
    expect(mask(`data-tile`, `acme-client-portal`)).toBe(`extension`);
});

// Everything PostHog's own project settings would otherwise decide is said here by name.
it(`tells posthog to record nothing of the workspace`, () => {
    const { session_recording: recording, ...options } = replayPrivacy((address) => `redacted:${address}`);
    expect(options).toEqual({ enable_recording_console_log: false, capture_performance: { network_timing: false, web_vitals_attribution: false } });
    expect(recording).toMatchObject({
        maskAllInputs: true,
        maskTextSelector: `*`,
        captureCanvas: { recordCanvas: false },
        recordBody: false,
        recordHeaders: false,
    });
    for (const drawn of [`.monaco-editor`, `.xterm`, `canvas`, `img`, `video`, `iframe`]) {
        expect(recording.blockSelector.split(`,`)).toContain(drawn);
    }
    const report = document.createElement(`p`);
    report.dataset[`replay`] = `diagnostic`;
    expect(recording.maskTextFn(`the network broke`, report)).toBe(`the network broke`);
    expect(recording.maskTextFn(`the network broke`, null)).toBe(`*** ******* *****`);
    const request = { name: `https://app.intentic.dev/workspace/src/a.ts`, entryType: `navigation`, startTime: 0, duration: 0 };
    expect(recording.maskCapturedNetworkRequestFn(request)).toEqual({ ...request, name: `redacted:${request.name}` });
    expect(recording.maskCapturedNetworkRequestFn({ ...request, isInitial: true })).toBeUndefined();
});
