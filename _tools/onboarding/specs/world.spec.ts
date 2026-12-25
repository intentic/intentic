import { expect, test } from "@playwright/test";
import { readWorldFile } from "../src/world-file.js";

// Asserts world facts the journey would otherwise hit as confusing failures later: an unsubstituted api origin looks
// like a broken login.

const world = readWorldFile();

test.skip(world.standDown !== undefined, world.standDown ?? ``);

test(`the SPA is served and knows where its api is`, async ({ page }) => {
    await page.goto(world.webUrl ?? ``);

    // Api origin is a `$API_URL` placeholder, substituted by the image's entrypoint at container start.
    const configured = await page.evaluate(() => (window as unknown as { env?: { api?: { url?: string } } }).env?.api?.url);
    expect(configured).toBe(world.apiUrl);
});

test(`the browser can call the api from the app's own origin`, async ({ page }) => {
    await page.goto(world.webUrl ?? ``);

    // Only check hitting the api from the page (cross-origin, credentialed); node-side pings don't cover this.
    const result = await page.evaluate(async (apiUrl) => {
        try {
            const response = await fetch(`${apiUrl}/api/auth/get-session`, { credentials: `include` });
            return { reached: true, status: response.status, signedIn: ((await response.json()) as { user?: unknown } | null)?.user !== undefined };
        } catch (error) {
            return { reached: false, why: String(error) };
        }
    }, world.apiUrl ?? ``);

    // Every spec after this assumes the seeded session it sees here.
    expect(result).toEqual({ reached: true, status: 200, signedIn: true });
});
