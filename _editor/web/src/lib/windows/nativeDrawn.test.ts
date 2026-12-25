import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { effectScope, ref } from "vue";
import type { NativeMessage } from "../../app/environments/nativeApp";
import { afterPaint } from "../afterPaint";

// What a page tells the Android app about the screen each route leads to: `drawn`, once the shell has come and no view on
// it still waits for its code. The tab is the app's from the first read on, so it says so before the modules are loaded.
sessionStorage.setItem(`intentic.embed`, `native`);
sessionStorage.setItem(`intentic.embed.back`, `app`);
const { announceBarReady, firstRouteMounted, holdFirstScreenUntil } = await import(`./firstScreenDrawn`);
const { heldFromDrawn, tellWhenDrawn } = await import(`./nativeDrawn`);

const told: NativeMessage[] = [];
beforeEach(() => {
    told.length = 0;
    window.intenticNative = { drawn: () => void told.push({ kind: `drawn` }) };
});
/** More paints than a page with nothing left to wait for takes to say it is drawn. */
const paints = async (): Promise<void> => {
    for (let paint = 0; paint < 6; paint += 1) {
        await afterPaint();
    }
};

it(`waits for the shell on the first route, and for a view's code on any`, async () => {
    let land: () => void = () => undefined;
    announceBarReady();
    holdFirstScreenUntil(new Promise<void>((resolve) => (land = resolve)));
    const outer = ref(true);
    const inner = ref(true);
    const view = effectScope();
    view.run(() => heldFromDrawn(() => outer.value));
    firstRouteMounted();
    void tellWhenDrawn();
    await paints();
    land();
    await paints();
    expect(told).toEqual([]);

    // The view lands holding one of its own.
    outer.value = false;
    view.run(() => heldFromDrawn(() => inner.value));
    await paints();
    expect(told).toEqual([]);
    inner.value = false;
    await waitFor(() => expect(told).toEqual([{ kind: `drawn` }]));
});

it(`says it once for the route the reader ended on, and lets go of a view that left`, async () => {
    const view = effectScope();
    view.run(() => heldFromDrawn(() => true));
    void tellWhenDrawn();
    await paints();
    expect(told).toEqual([]);
    void tellWhenDrawn();
    view.stop();
    await waitFor(() => expect(told).toEqual([{ kind: `drawn` }]));
    await paints();
    expect(told).toEqual([{ kind: `drawn` }]);
});
