import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { insidePath, page as pages } from "@intentic/sandbox-contract/app-routes";
import { expect, test } from "@playwright/test";
import { newPerson } from "../signin/google.js";
import { giveSandbox, keepSandboxSession, signIn } from "../signin/sandbox-of.js";
import { stackUrls } from "../signin/tier.js";
import { twoDaemons } from "./copies-tier.js";

// A PERSON WITH TWO SANDBOXES MAKES THE EMPTY ONE LIKE THE OTHER: the copy page opened as the offer on a new sandbox
// opens it, one press, and what was there is here. Its claim is the seam nothing else holds: the editor carrying the two
// words between two real daemons, and the page drawing what the real one says of a plan and a job.

const FROM = { id: `copies-from`, name: `Workshop` };
const TO = { id: `copies-to`, name: `New PC` };

test(`one press makes an empty sandbox like the other one`, async ({ browser }) => {
    const { from, to } = twoDaemons();
    const person = newPerson(`copies`);
    const context = await browser.newContext({ locale: `en-US`, viewport: { width: 1280, height: 900 }, serviceWorkers: `block` });
    const page = await signIn(context, person);
    await giveSandbox(person, { ...FROM, ...from });
    await giveSandbox(person, { ...TO, ...to });
    await keepSandboxSession(page, person, FROM.id);
    await keepSandboxSession(page, person, TO.id);

    const address = `${stackUrls().web}${insidePath(TO.id, pages.sandboxSettings(`copy`, { query: { from: FROM.id } }))}`;
    await page.goto(address);
    const bar = page.locator(`[data-copy-bar]`);
    await expect(bar).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`plan.png`), fullPage: true });
    await bar.getByRole(`button`, { name: /^Copy/u }).click();

    const job = page.locator(`[data-copy-job]`);
    await expect(job).toContainText(`Copied from ${FROM.name}`);
    await page.screenshot({ path: test.info().outputPath(`done.png`), fullPage: true });
    await expect(job.getByRole(`button`, { name: `Try again` })).toHaveCount(0);
    expect(await readFile(join(to.workspace, `notes/plan.md`), `utf8`)).toBe(`Ship it.\n`);
    expect(await readFile(join(to.workspace, `AGENTS.md`), `utf8`)).toContain(`Write tests.`);

    // Looked at again, there is nothing left to bring.
    await page.goto(address);
    await expect(page.locator(`[data-copy-item]`)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath(`again.png`), fullPage: true });
    await context.close();
});
