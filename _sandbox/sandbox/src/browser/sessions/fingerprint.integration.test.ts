import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserFingerprint } from "./fingerprint.js";
import { stealthInit } from "./stealth.js";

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
    // Binding one profile's exit doesn't move an unbound neighbor's clock.
    expect(neighbour.timezoneId).toBe(home.timezoneId);
    expect(neighbour.locale).toBe(home.locale);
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
        const device = await browserFingerprint(tempRoot(), "reddit");
        // Full executablePath, not headless (the image deletes that shell); fine here since only script values matter.
        const browser = await chromium.launch({
            headless: true,
            executablePath: chromium.executablePath(),
            args: ["--no-sandbox", "--disable-dev-shm-usage"],
        });
        try {
            const context = await browser.newContext({ locale: device.locale, timezoneId: device.timezoneId });
            await context.addInitScript(stealthInit(device));
            const page = await context.newPage();
            await page.goto("about:blank");
            const seen = (await page.evaluate(`(() => {
                const gl = document.createElement('canvas').getContext('webgl');
                const ext = gl.getExtension('WEBGL_debug_renderer_info');
                return {
                    vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),
                    renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
                    cores: navigator.hardwareConcurrency,
                    memory: navigator.deviceMemory,
                    languages: [...navigator.languages],
                    language: navigator.language,
                    webdriver: navigator.webdriver,
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                    source: WebGLRenderingContext.prototype.getParameter.toString(),
                };
            })()`)) as {
                vendor: string;
                renderer: string;
                cores: number;
                memory: number;
                languages: string[];
                language: string;
                webdriver: unknown;
                timezone: string;
                source: string;
            };

            // SwiftShader is what a GPU-less machine reports; no desktop does.
            expect(seen.vendor).toBe(device.webglVendor);
            expect(seen.renderer).toBe(device.webglRenderer);
            expect(seen.renderer).not.toContain("SwiftShader");
            // Confirms hardwareConcurrency is overridden; the host's real core count would give away a container.
            expect(seen.cores).toBe(device.hardwareConcurrency);
            expect(seen.memory).toBe(device.deviceMemory);
            expect(seen.webdriver).toBeUndefined();
            // locale and navigator.language must agree, or the Accept-Language header contradicts the script.
            expect(seen.languages).toEqual([...device.languages]);
            expect(seen.language).toBe(device.locale);
            expect(seen.timezone).toBe(device.timezoneId);
            // getParameter's source must still read as native code, not the patch.
            expect(seen.source).toContain("[native code]");
        } finally {
            await browser.close();
        }
    },
    { timeout: 60_000 },
);
