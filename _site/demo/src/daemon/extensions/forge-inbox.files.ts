import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";

// What the demo's pull requests change, file by file, for the diff its Issues & PRs board opens over itself
// (forge-inbox.backend.ts): two whole sides, a lockfile too big to send twice as the forge's patch of it, a picture that is
// only named.

const SIGNUP_BEFORE = `import { expect, test } from "@playwright/test";
import { inbox } from "./support/inbox";

test("a new customer signs up and confirms the address", async ({ page }) => {
    const address = inbox.fresh();
    await page.goto("/signup");
    await page.getByLabel("Email").fill(address);
    await page.getByRole("button", { name: "Create account" }).click();

    // Give the mail time to arrive.
    await page.waitForTimeout(2000);
    const mail = await inbox.latest(address);
    await page.goto(mail.link("Confirm"));

    await expect(page.getByText("You're in")).toBeVisible();
});
`;
const SIGNUP_AFTER = `import { expect, test } from "@playwright/test";
import { inbox } from "./support/inbox";

test("a new customer signs up and confirms the address", async ({ page }) => {
    const address = inbox.fresh();
    await page.goto("/signup");
    await page.getByLabel("Email").fill(address);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Check your email")).toBeVisible();

    // The mail queue drains in bursts, so wait for this address's own mail, not for a time.
    const mail = await inbox.waitFor(address, {
        subject: /confirm/i,
        timeout: 15_000,
    });
    await page.goto(mail.link("Confirm"));

    await expect(page.getByText("You're in")).toBeVisible();
});
`;
const CURRENCY_BEFORE = `const FORMATS = {
    EUR: new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }),
    USD: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }),
};

export const money = (cents: number, currency: keyof typeof FORMATS): string => FORMATS[currency].format(cents / 100);
`;
const CURRENCY_AFTER = `const FORMATS = {
    EUR: new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }),
    PLN: new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN", minimumFractionDigits: 2 }),
    USD: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }),
};

export type Currency = keyof typeof FORMATS;

export const money = (cents: number, currency: Currency): string => FORMATS[currency].format(cents / 100);
`;
const LOCALE_AFTER = `${JSON.stringify(
    {
        cart: { title: "Koszyk", empty: "Koszyk jest pusty", items: "{count} produkt | {count} produkty | {count} produktów" },
        pay: { title: "Płatność", button: "Zapłać {total}", refused: "Bank odrzucił płatność. Spróbuj innej karty." },
        address: { street: "Ulica i numer", city: "Miasto", postcode: "Kod pocztowy" },
    },
    null,
    4,
)}
`;
const PACKAGE = (vite: string): string => `{
    "name": "shop-web",
    "private": true,
    "scripts": { "dev": "vite", "build": "vite build" },
    "devDependencies": {
        "typescript": "^5.8.2",
        "vite": "${vite}"
    }
}
`;

const FILES: Readonly<Record<string, FileDiff>> = {
    "e2e/signup.spec.ts": { before: SIGNUP_BEFORE, after: SIGNUP_AFTER },
    "e2e/__screenshots__/signup.png": { binary: true },
    "src/checkout/currency.ts": { before: CURRENCY_BEFORE, after: CURRENCY_AFTER },
    "src/checkout/locales/pl.json": { after: LOCALE_AFTER },
    "src/checkout/locales/index.ts": {
        before: `import de from "./de.json";\nimport en from "./en.json";\n\nexport const locales = { de, en };\n`,
        after: `import de from "./de.json";\nimport en from "./en.json";\nimport pl from "./pl.json";\n\nexport const locales = { de, en, pl };\n`,
    },
    "package.json": { before: PACKAGE("^6.2.4"), after: PACKAGE("^6.3.1") },
    "pnpm-lock.yaml": {
        partial: {
            beforeBytes: 812_440,
            afterBytes: 812_466,
            patch: `@@ -118,8 +118,8 @@ importers:\n         specifier: ^5.8.2\n         version: 5.8.2\n       vite:\n-        specifier: ^6.2.4\n-        version: 6.2.4(@types/node@22.13.10)\n+        specifier: ^6.3.1\n+        version: 6.3.1(@types/node@22.13.10)\n \n packages:\n \n@@ -4410,8 +4410,8 @@ packages:\n   vfile@6.0.3:\n     resolution: {integrity: sha512-KzIbH}\n \n-  vite@6.2.4:\n-    resolution: {integrity: sha512-veHMS}\n+  vite@6.3.1:\n+    resolution: {integrity: sha512-kkzzk}\n     engines: {node: ^18.0.0 || ^20.0.0 || >=22.0.0}\n     hasBin: true\n     peerDependencies:`,
        },
    },
};

/** One changed file's two sides; a file nothing is written for reads as a line changed in it. */
export const fileSides = (path: string): FileDiff =>
    FILES[path] ?? { before: `// ${path}\nexport const ready = false;\n`, after: `// ${path}\nexport const ready = true;\n` };
