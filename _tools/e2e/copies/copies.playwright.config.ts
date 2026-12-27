import { defineConfig } from "@playwright/test";
import { RESULTS_DIR } from "./copies-tier.js";

// COPYING FROM ANOTHER SANDBOX, WHOLE: this commit's editor on the sign-in tier's platform, and two daemons of this
// commit's source, one set up and one empty. What the demo cannot show, since its daemons are stand-ins.
export default defineConfig({
    testDir: `.`,
    testMatch: `*.spec.ts`,
    globalSetup: `./copies-boot`,
    workers: 1,
    retries: 0,
    // Hang bounds, not latency.
    timeout: 180_000,
    expect: { timeout: 45_000 },
    reporter: [[`list`]],
    outputDir: RESULTS_DIR,
    use: {
        channel: `chromium`,
        locale: `en-US`,
        viewport: { width: 1280, height: 900 },
        // The daemons run with their auth off, which also leaves their CORS headers off.
        launchOptions: { args: [`--disable-web-security`] },
        trace: `retain-on-failure`,
    },
});
