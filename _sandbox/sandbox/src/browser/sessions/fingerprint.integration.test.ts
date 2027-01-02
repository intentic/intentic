import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDisplay, releaseDisplay } from "../cast/display.js";
import { browserDevice, browserFingerprint, keepBrowserDevice } from "./fingerprint.js";
import { stealthInit, WEBRTC_NO_LEAK_ARG } from "./stealth.js";

// Skips when Chromium isn't installed on disk.
const chromiumInstalled = async (): Promise<boolean> => {
    try {
        const { chromium } = await import("playwright");
        return existsSync(chromium.executablePath());
    } catch {
        return false;
    }
};

// Fresh workspace root; the seed is minted per workspace.
const tempRoot = (): string => mkdtempSync(join(tmpdir(), "fingerprint-live-"));

// Six owners at once: one could collide by chance, but all six agreeing means the seeds didn't differ.
test("two owners in one sandbox are two machines, and so is one owner in two sandboxes", async () => {
    const owners = ["reddit", "alice", "bob", "carol", "dave", "erin"];
    const machines = async (root: string): Promise<string[]> =>
        (await Promise.all(owners.map((owner) => browserFingerprint(root, owner)))).map((device) => `${device.webglRenderer}|${String(device.hardwareConcurrency)}`);
    const [here, there] = await Promise.all([machines(tempRoot()), machines(tempRoot())]);
    expect(new Set(here).size).toBeGreaterThan(1);
    expect(here).not.toEqual(there);
});

// Guards the race when several profiles ask before the seed file exists: the losing writer must still read back the
// winner's seed.
test("profiles that all reach a cold workspace at once still agree on one device", async () => {
    const root = tempRoot();
    const owners = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi"];
    const devices = await Promise.all(owners.map((owner) => browserFingerprint(root, owner)));
    expect(new Set(devices.map((device) => `${device.timezoneId}|${device.locale}`)).size).toBe(1);
    // Confirms the seed is persisted: a later launch reproduces the same devices.
    const again = await Promise.all(owners.map((owner) => browserFingerprint(root, owner)));
    expect(again).toEqual(devices);
});

// A bound profile's clock/language follow its exit's country, but GPU/cores/memory stay derived from the seed, so it's
// the same machine in a new place.
test("a profile behind a geo exit takes that country's clock, and keeps its own machine", async () => {
    const root = tempRoot();
    const berlin = { locale: "de-DE", timezoneId: "Europe/Berlin", languages: ["de-DE", "de", "en"] };
    const [home, abroad, neighbour] = await Promise.all([
        browserFingerprint(root, "alice"),
        browserFingerprint(root, "alice", berlin),
        browserFingerprint(root, "bob"),
    ]);
    expect(abroad.locale).toBe("de-DE");
    expect(abroad.timezoneId).toBe("Europe/Berlin");
    expect(abroad.languages).toEqual(["de-DE", "de", "en"]);
    // Same owner, same hardware: only the place moved.
    expect(abroad.webglRenderer).toBe(home.webglRenderer);
    expect(abroad.hardwareConcurrency).toBe(home.hardwareConcurrency);
    expect(abroad.deviceMemory).toBe(home.deviceMemory);
    expect(abroad.canvasSeed).toBe(home.canvasSeed);
    expect(abroad.audioSeed).toBe(home.audioSeed);
    expect(abroad.screen).toEqual(home.screen);
    // Binding one profile's exit doesn't move an unbound neighbor's clock.
    expect(neighbour.timezoneId).toBe(home.timezoneId);
    expect(neighbour.locale).toBe(home.locale);
});

// Older .device.json files carry only gpu and machine; reading them fills in the newer draws cleanly without rejecting.
test("legacy device records without canvas, audio or screen still load and keep their gpu and machine", async () => {
    const root = tempRoot();
    await keepBrowserDevice(root, "legacy", { gpu: 3, machine: 1 });
    const loaded = await browserDevice(root, "legacy");
    expect(loaded.gpu).toBe(3);
    expect(loaded.machine).toBe(1);
    expect(Number.isInteger(loaded.canvas)).toBe(true);
    expect(Number.isInteger(loaded.audio)).toBe(true);
    expect(Number.isInteger(loaded.screen)).toBe(true);
    expect(await browserDevice(root, "legacy")).toEqual(loaded);
});

// Checks what the page actually receives, not just what's derived.
// Evaluated as a string because the daemon compiles without DOM lib types.
test(
    "a page sees the owner's device, not the server underneath it",
    async () => {
        if (!(await chromiumInstalled())) {
            return;
        }
        const { chromium } = await import("playwright");
        const root = tempRoot();
        const [deviceA, deviceB] = await Promise.all([browserFingerprint(root, "reddit"), browserFingerprint(root, "bob")]);
        // Full executablePath, not headless (the image deletes that shell); fine here since only script values matter.
        const browser = await chromium.launch({
            headless: true,
            executablePath: chromium.executablePath(),
            args: ["--no-sandbox", "--disable-dev-shm-usage"],
        });
        try {
            const probe = async (device: typeof deviceA, raw = false) => {
                const context = await browser.newContext({ locale: device.locale, timezoneId: device.timezoneId });
                if (!raw) {
                    await context.addInitScript(stealthInit(device));
                }
                const page = await context.newPage();
                await page.goto("about:blank");
                const seen = (await page.evaluate(`(async () => {
                    const gl = document.createElement('canvas').getContext('webgl');
                    const beforeExt = gl.getParameter(37445);
                    const ext = gl.getExtension('WEBGL_debug_renderer_info');
                    const gl2 = document.createElement('canvas').getContext('webgl2');
                    const ext2 = gl2 ? gl2.getExtension('WEBGL_debug_renderer_info') : null;

                    // 2D text canvas: full read, sub-rect read, repeat read, toDataURL decode, toBlob decode.
                    const drawText = (c) => {
                        const g = c.getContext('2d');
                        g.textBaseline = 'top';
                        g.font = '14px Arial';
                        g.fillStyle = '#f60';
                        g.fillRect(125, 1, 62, 20);
                        g.fillStyle = '#069';
                        g.fillText('Cwm fjordbank glyphs vext quiz', 2, 15);
                        return g;
                    };
                    const hash = (data) => {
                        let h = 2166136261;
                        for (let i = 0; i < data.length; i++) { h ^= data[i]; h = Math.imul(h, 16777619); }
                        return (h >>> 0).toString(16);
                    };
                    const c = document.createElement('canvas'); c.width = 240; c.height = 60;
                    const g = drawText(c);
                    const full = g.getImageData(0, 0, 240, 60);
                    const fullAgain = g.getImageData(0, 0, 240, 60);
                    const sub = g.getImageData(2, 15, 20, 20);
                    let subMismatch = 0;
                    for (let y = 0; y < 20; y++) {
                        for (let x = 0; x < 20; x++) {
                            const si = (y * 20 + x) * 4;
                            const fi = ((y + 15) * 240 + (x + 2)) * 4;
                            if (sub.data[si] !== full.data[fi] || sub.data[si + 1] !== full.data[fi + 1] || sub.data[si + 2] !== full.data[fi + 2] || sub.data[si + 3] !== full.data[fi + 3]) {
                                subMismatch++;
                            }
                        }
                    }
                    const dataUrl1 = c.toDataURL();
                    const dataUrl2 = c.toDataURL();
                    // Decode dataURL back via a fresh untouched canvas context? Wait: drawImage sets vector on target;
                    // use createImageBitmap? Even better: compare hash of blob bytes and repeat determinism.
                    const blob = await new Promise((resolve) => c.toBlob(resolve));
                    const blobBytes = new Uint8Array(await blob.arrayBuffer());

                    // Solid fill stays exact.
                    const solid = document.createElement('canvas'); solid.width = 20; solid.height = 20;
                    const sg = solid.getContext('2d');
                    sg.fillStyle = 'rgb(123, 45, 67)';
                    sg.fillRect(0, 0, 20, 20);
                    const sp = sg.getImageData(10, 10, 1, 1).data;

                    // putImageData -> getImageData round-trip stays exact even on a canvas that already drew text.
                    const rt = new Uint8ClampedArray([10, 20, 30, 255, 200, 100, 50, 255, 40, 80, 120, 255, 90, 10, 200, 255]);
                    g.putImageData(new ImageData(rt, 2, 2), 200, 40);
                    const rtBack = [...g.getImageData(200, 40, 2, 2).data];

                    // OffscreenCanvas 2D works without throwing.
                    const oc = new OffscreenCanvas(240, 60);
                    const og = oc.getContext('2d');
                    og.font = '14px Arial';
                    og.fillStyle = '#f60'; og.fillRect(10, 10, 60, 20);
                    og.fillStyle = '#069'; og.fillText('Offscreen test', 2, 15);
                    const ocBlob = await oc.convertToBlob();
                    const ocFull = og.getImageData(0, 0, 240, 60).data;

                    // Audio: startRendering, oncomplete, copyFromChannel, silence, user buffer.
                    const renderTone = async () => {
                        const oac = new OfflineAudioContext(1, 5000, 44100);
                        const osc = oac.createOscillator(); osc.type = 'triangle'; osc.frequency.value = 10000;
                        const comp = oac.createDynamicsCompressor();
                        osc.connect(comp); comp.connect(oac.destination); osc.start(0);
                        return await oac.startRendering();
                    };
                    const buf1 = await renderTone();
                    const ch1 = buf1.getChannelData(0);
                    const copied = new Float32Array(500);
                    buf1.copyFromChannel(copied, 0, 4500);
                    let audioSum = 0; let copyMismatch = 0;
                    for (let i = 4500; i < 5000; i++) {
                        audioSum += Math.abs(ch1[i]);
                        if (ch1[i] !== copied[i - 4500]) copyMismatch++;
                    }
                    const eventSum = await new Promise((resolve) => {
                        const oac = new OfflineAudioContext(1, 5000, 44100);
                        const osc = oac.createOscillator(); osc.type = 'triangle'; osc.frequency.value = 10000;
                        const comp = oac.createDynamicsCompressor();
                        osc.connect(comp); comp.connect(oac.destination); osc.start(0);
                        oac.oncomplete = (ev) => {
                            const d = ev.renderedBuffer.getChannelData(0);
                            let s = 0; for (let i = 4500; i < 5000; i++) s += Math.abs(d[i]);
                            resolve(s);
                        };
                        oac.startRendering();
                    });
                    const silentOac = new OfflineAudioContext(1, 100, 44100);
                    const silentBuf = await silentOac.startRendering();
                    const silentNonZero = silentBuf.getChannelData(0).some((v) => v !== 0);
                    const userBuf = new AudioBuffer({ length: 4, sampleRate: 44100 });
                    userBuf.copyToChannel(new Float32Array([0.1, 0.25, -0.5, 0.75]), 0);
                    const userOut = [...userBuf.getChannelData(0)];

                    const getParam = WebGLRenderingContext.prototype.getParameter;
                    return {
                        vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),
                        renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
                        vendor2: gl2 ? gl2.getParameter(ext2.UNMASKED_VENDOR_WEBGL) : null,
                        beforeExt,
                        cores: navigator.hardwareConcurrency,
                        memory: navigator.deviceMemory,
                        languages: [...navigator.languages],
                        sameLanguagesRef: navigator.languages === navigator.languages,
                        language: navigator.language,
                        webdriver: navigator.webdriver,
                        navOwnProps: Object.getOwnPropertyNames(navigator),
                        screenOwnProps: Object.getOwnPropertyNames(screen),
                        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                        source: getParam.toString(),
                        fnProtoSource: Function.prototype.toString.call(getParam),
                        hasOwnToString: Object.prototype.hasOwnProperty.call(getParam, 'toString'),
                        toStringOfToString: getParam.toString.toString(),
                        canvasHash: hash(full.data),
                        canvasRepeatMatch: hash(full.data) === hash(fullAgain.data),
                        subMismatch,
                        dataUrlStable: dataUrl1 === dataUrl2,
                        blobHash: hash(blobBytes),
                        fullBytes: Array.from(full.data),
                        dataUrl1,
                        solidPixel: [...sp],
                        rtBack,
                        rtExpected: [...rt],
                        ocHash: hash(ocFull),
                        ocBlobLen: ocBlob.size,
                        audioSum,
                        eventSum,
                        copyMismatch,
                        silentNonZero,
                        userOut,
                    };
                })()`)) as {
                    vendor: string;
                    renderer: string;
                    vendor2: string | null;
                    beforeExt: unknown;
                    cores: number;
                    memory: number;
                    languages: string[];
                    sameLanguagesRef: boolean;
                    language: string;
                    webdriver: unknown;
                    navOwnProps: string[];
                    screenOwnProps: string[];
                    timezone: string;
                    source: string;
                    fnProtoSource: string;
                    hasOwnToString: boolean;
                    toStringOfToString: string;
                    canvasHash: string;
                    canvasRepeatMatch: boolean;
                    subMismatch: number;
                    dataUrlStable: boolean;
                    blobHash: string;
                    fullBytes: number[];
                    dataUrl1: string;
                    solidPixel: number[];
                    rtBack: number[];
                    rtExpected: number[];
                    ocHash: string;
                    ocBlobLen: number;
                    audioSum: number;
                    eventSum: number;
                    copyMismatch: number;
                    silentNonZero: boolean;
                    userOut: number[];
                };
                await context.close();
                return seen;
            };

            const [raw, seenA, seenB] = await Promise.all([probe(deviceA, true), probe(deviceA), probe(deviceB)]);

            // SwiftShader is what a GPU-less machine reports; no desktop does.
            expect(seenA.vendor).toBe(deviceA.webglVendor);
            expect(seenA.renderer).toBe(deviceA.webglRenderer);
            expect(seenA.vendor2).toBe(deviceA.webglVendor);
            expect(seenA.renderer).not.toContain("SwiftShader");
            // UNMASKED_VENDOR_WEBGL stays null before WEBGL_debug_renderer_info is requested.
            expect(seenA.beforeExt).toBeNull();
            expect(seenA.cores).toBe(deviceA.hardwareConcurrency);
            expect(seenA.memory).toBe(deviceA.deviceMemory);
            // Real desktop Chrome exposes webdriver as false on Navigator.prototype, with zero own properties on navigator.
            expect(seenA.webdriver).toBe(false);
            expect(seenA.navOwnProps).toEqual([]);
            expect(seenA.screenOwnProps).toEqual([]);
            expect(seenA.languages).toEqual([...deviceA.languages]);
            expect(seenA.sameLanguagesRef).toBe(true);
            expect(seenA.language).toBe(deviceA.locale);
            expect(seenA.timezone).toBe(deviceA.timezoneId);
            // Function.prototype.toString.call, fn.toString and fn.toString.toString all report [native code], with no own toString.
            expect(seenA.source).toContain("[native code]");
            expect(seenA.fnProtoSource).toBe("function getParameter() { [native code] }");
            expect(seenA.hasOwnToString).toBe(false);
            expect(seenA.toStringOfToString).toBe("function toString() { [native code] }");
            // Decoding toDataURL() in an unpatched context must match getImageData() byte for byte (no premultiplied-alpha drift).
            const decodeCtx = await browser.newContext();
            try {
                const decodePage = await decodeCtx.newPage();
                const decodeDiffs = await decodePage.evaluate(
                    `(async () => {
                        const img = await new Promise((resolve, reject) => {
                            const el = new Image();
                            el.onload = () => resolve(el);
                            el.onerror = reject;
                            el.src = ${JSON.stringify(seenA.dataUrl1)};
                        });
                        const c = document.createElement('canvas'); c.width = 240; c.height = 60;
                        const g = c.getContext('2d'); g.drawImage(img, 0, 0);
                        const decoded = g.getImageData(0, 0, 240, 60).data;
                        const direct = ${JSON.stringify(seenA.fullBytes)};
                        let diffs = 0;
                        for (let i = 0; i < direct.length; i++) if (decoded[i] !== direct[i]) diffs++;
                        return diffs;
                    })()`,
                );
                expect(decodeDiffs).toBe(0);
            } finally {
                await decodeCtx.close();
            }
            // Canvas: consistent per profile, distinct across owners & from raw, sub-rect matches full, solid/putImageData stay exact.
            expect(seenA.canvasRepeatMatch).toBe(true);
            expect(seenA.dataUrlStable).toBe(true);
            expect(seenA.subMismatch).toBe(0);
            expect(seenA.canvasHash).not.toBe(raw.canvasHash);
            expect(seenA.canvasHash).not.toBe(seenB.canvasHash);
            expect(seenA.blobHash).not.toBe(raw.blobHash);
            expect(seenA.blobHash).not.toBe(seenB.blobHash);
            expect(seenA.ocHash).not.toBe(raw.ocHash);
            expect(seenA.ocBlobLen).toBeGreaterThan(0);
            expect(seenA.solidPixel).toEqual([123, 45, 67, 255]);
            expect(seenA.rtBack).toEqual(seenA.rtExpected);
            // Audio: consistent across startRendering/oncomplete/copyFromChannel, distinct across owners & from raw, silence & user buffers untouched.
            expect(seenA.copyMismatch).toBe(0);
            expect(seenA.eventSum).toBe(seenA.audioSum);
            expect(seenA.audioSum).not.toBe(raw.audioSum);
            expect(seenA.audioSum).not.toBe(seenB.audioSum);
            expect(seenA.silentNonZero).toBe(false);
            expect(seenA.userOut).toEqual(raw.userOut);
        } finally {
            await browser.close();
        }
    },
    { timeout: 60_000 },
);

// On an unresized cast Xvfb (3840x2400), screen and matchMedia report the owner's desktop resolution rather than the cast ceiling.
test(
    "an unresized cast screen reports the owner's screen size and matching media queries",
    async () => {
        if (!(await chromiumInstalled()) || !existsSync("/usr/bin/Xvfb")) {
            return;
        }
        const { chromium } = await import("playwright");
        const displayKey = "fingerprint-screen-test";
        const display = await ensureDisplay(displayKey);
        const device = await browserFingerprint(tempRoot(), "reddit");
        const dir = tempRoot();
        try {
            const context = await chromium.launchPersistentContext(dir, {
                headless: false,
                executablePath: chromium.executablePath(),
                env: { ...process.env, DISPLAY: display.name },
                viewport: null,
                args: ["--no-sandbox", "--disable-dev-shm-usage", "--window-size=1280,880", WEBRTC_NO_LEAK_ARG],
            });
            try {
                await context.addInitScript(stealthInit(device));
                const page = context.pages()[0] ?? (await context.newPage());
                await page.goto("about:blank");
                const seen = await page.evaluate(`(() => {
                    const m1 = window.matchMedia('(device-width: ${device.screen.width}px)');
                    const m2 = window.matchMedia('(device-width: 3840px)');
                    return {
                        w: screen.width,
                        h: screen.height,
                        aw: screen.availWidth,
                        ah: screen.availHeight,
                        exactMatch: m1.matches,
                        exactMedia: m1.media,
                        castMatch: m2.matches,
                        mediaFn: Function.prototype.toString.call(window.matchMedia),
                    };
                })()`);
                expect(seen).toEqual({
                    w: device.screen.width,
                    h: device.screen.height,
                    aw: device.screen.width,
                    ah: device.screen.availHeight,
                    exactMatch: true,
                    exactMedia: `(device-width: ${device.screen.width}px)`,
                    castMatch: false,
                    mediaFn: "function matchMedia() { [native code] }",
                });
            } finally {
                await context.close();
            }
        } finally {
            releaseDisplay(displayKey);
        }
    },
    { timeout: 60_000 },
);
