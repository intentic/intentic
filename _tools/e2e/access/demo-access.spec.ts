import { page as pages } from "@intentic/sandbox-contract/app-routes";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_SCREENS, demoPage, visitDemo } from "../fixtures/demo-pages.js";

// WHAT A PERSON BELOW THE OWNER MEETS, SCREEN BY SCREEN. The demo's daemon refuses each tier below its routes' floors
// with the daemon's own check (_site/demo/src/floors.ts, `?as=`), and logs every refusal it makes. The editor is meant
// to foresee each of them and never send it (_editor/web/src/client/sandbox/access/): a refusal that reaches the daemon
// is a read or a press the editor offered someone who could only be refused. And no screen may say an access refusal
// as a failure: the daemon's sentence in a red notice is what this suite was written against.

const TIERS = [`maintainer`, `collaborator`, `viewer`, `guest`] as const;

// Every screen, each inside the demo's sandbox but Home: a guest's fence and the hub send the ones a tier may not see
// elsewhere, and that is part of what is checked.
const SCREENS = DEMO_SCREENS;

// How long a screen is left for its reads to go out: the background loader and the polls run on idle beats.
const SETTLE_MS = 3_000;

// The daemon's words for an access refusal, which no screen may put in front of a person.
const REFUSAL_WORDS = /access required|not open to a guest member|running agents is not on for you/i;

const visit = async (page: Page, base: string, screen: string): Promise<void> => {
    await visitDemo(page, base, screen);
    await page.waitForTimeout(SETTLE_MS);
};

for (const tier of TIERS) {
    test(`a ${tier} is never offered a refusal, and never shown one`, async ({ page }) => {
        const refused: string[] = [];
        page.on(`console`, (message) => {
            const text = message.text();
            if (text.startsWith(`[demo] ${tier} refused `)) {
                refused.push(text);
            }
        });
        await page.goto(demoPage(pages.chat({ query: { as: tier, mode: `full` } })), { waitUntil: `domcontentloaded` });
        await expect(page.locator(`#main-content`)).toBeVisible();
        const base = new URL(test.info().project.use.baseURL ?? page.url()).pathname;
        const shown: string[] = [];
        for (const screen of SCREENS) {
            await visit(page, base, screen);
            for (const alert of await page.getByRole(`alert`).allInnerTexts()) {
                if (REFUSAL_WORDS.test(alert)) {
                    shown.push(`${screen}: ${alert.replace(/\s+/g, ` `)}`);
                }
            }
        }
        expect(shown).toEqual([]);
        expect(refused).toEqual([]);
    });
}
