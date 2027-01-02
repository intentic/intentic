import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { CHROMIUM_WINDOW_ARGS, ensureDisplay, releaseDisplay } from "../cast/display.js";
import { connectTabHelper, writeTabHelper } from "../tabs/tab-helper.js";
import { type OwnerBrowser, launchOwnerBrowser } from "./owner-browser.js";
import { readyProtectedVideo } from "./protected-video.js";

// What a sandbox needs of its Chromium that a build of it can lack while it starts and draws like any other: what it says
// it is, the licensed decoders, a page nothing is laid over, the extension a window reads its tabs through, and protected
// video once Google's decoder is fetched, which takes a network. Asked of
// every build of our own before it is published (.github/workflows/browser-chrome.yml), whose lane fails without a
// browser rather than standing down.

const playwright = await import("playwright").catch(() => undefined);
const machine = requires(
    playwright !== undefined && existsSync(playwright.chromium.executablePath()) && existsSync("/usr/bin/Xvfb"),
    "Xvfb and Playwright's Chromium",
    {
        lane: "browser",
    },
);

const DISPLAY_KEY = `sandbox-chromium-test-${String(process.pid)}`;
let dir: string;
let server: Server;
let browser: OwnerBrowser | undefined;

beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sandbox-chromium-"));
    server = createServer((_request, response) => {
        response.setHeader("content-type", "text/html");
        response.end("<!doctype html><title>page</title>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
    await browser?.close();
    server.close();
    releaseDisplay(DISPLAY_KEY);
    rmSync(dir, { recursive: true, force: true });
});

// The person's own window as own-browser.ts opens it.
const open = async (): Promise<OwnerBrowser> => {
    if (playwright === undefined) {
        throw new Error("unreachable: guarded by skipIf");
    }
    const display = await ensureDisplay(DISPLAY_KEY);
    const executablePath = playwright.chromium.executablePath();
    const userDataDir = join(dir, "profile");
    const failed: unknown[] = [];
    await readyProtectedVideo(dir, userDataDir, executablePath, { warn: (fields) => void failed.push(fields) });
    expect(failed).toEqual([]);
    return launchOwnerBrowser(playwright, {
        executablePath,
        userDataDir,
        display: display.name,
        fingerprint: {
            webglVendor: "",
            webglRenderer: "",
            hardwareConcurrency: 4,
            deviceMemory: 8,
            canvasSeed: 1,
            audioSeed: 2,
            screen: { width: 1920, height: 1080, availHeight: 1040 },
            locale: "en-US",
            timezoneId: "Europe/Warsaw",
            languages: ["en-US", "en"],
        },
        windowArgs: CHROMIUM_WINDOW_ARGS,
        extensions: [await writeTabHelper(dir)],
    });
};

test.skipIf(!machine.runs)(
    machine.title("the sandbox's Chromium is Chromium by name, decodes H.264 and AAC, plays protected video, leaves the page the whole window and loads the tab helper"),
    async () => {
        browser = await open();
        const page = browser.context.pages()[0] ?? (await browser.context.newPage());
        await page.goto(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`);
        // The window goes fullscreen a moment after it opens, later on a busy machine. One that keeps something over the
        // page is told below, by how much.
        await page.waitForFunction(() => window.outerHeight === window.innerHeight, undefined, { timeout: 15_000 }).catch(() => undefined);

        const seen = await page.evaluate(async () => {
            // A frame through the encoder calls use and back through the decoder a video uses: that both are there and
            // work, where `isTypeSupported` only says what the build believes of itself.
            const frameThroughH264 = async (): Promise<string> => {
                const config = { codec: "avc1.42001f", width: 320, height: 240 };
                const drawn: string[] = [];
                const failed = (error: DOMException): void => void drawn.push(error.message);
                const decoder = new VideoDecoder({
                    output: (frame) => {
                        drawn.push(`${String(frame.displayWidth)}x${String(frame.displayHeight)}`);
                        frame.close();
                    },
                    error: failed,
                });
                decoder.configure({ codec: config.codec });
                const encoder = new VideoEncoder({ output: (chunk) => decoder.decode(chunk), error: failed });
                encoder.configure({ ...config, avc: { format: "annexb" } });
                const canvas = new OffscreenCanvas(config.width, config.height);
                canvas.getContext("2d")?.fillRect(0, 0, 100, 100);
                const frame = new VideoFrame(canvas, { timestamp: 0 });
                encoder.encode(frame, { keyFrame: true });
                frame.close();
                await encoder.flush();
                await decoder.flush();
                return drawn.join(" ");
            };
            const protectedVideo = async (): Promise<string> => {
                const access = await navigator.requestMediaKeySystemAccess("com.widevine.alpha", [
                    { initDataTypes: ["cenc"], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: "SW_SECURE_CRYPTO" }] },
                ]);
                return (await access.createMediaKeys()).constructor.name;
            };
            const { brands } = (navigator as Navigator & { userAgentData: { brands: { brand: string }[] } }).userAgentData;
            return {
                brands: brands.map(({ brand }) => brand).filter((brand) => !/not.*brand/i.test(brand)),
                h264: await frameThroughH264(),
                aac: (await AudioDecoder.isConfigSupported({ codec: "mp4a.40.2", sampleRate: 48_000, numberOfChannels: 2 })).supported,
                film: MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028,mp4a.40.2"'),
                protectedVideo: await protectedVideo().catch((error: Error) => error.message),
                overThePage: window.outerHeight - window.innerHeight,
            };
        });
        expect(seen).toEqual({ brands: ["Chromium"], h264: "320x240", aac: true, film: true, protectedVideo: "MediaKeys", overThePage: 0 });
        const { targetInfo } = await (await browser.context.newCDPSession(page)).send("Target.getTargetInfo");
        expect(await (await connectTabHelper(browser.context))?.mute(targetInfo.targetId, true)).toBe(true);
    },
    90_000,
);
