// HOW MUCH A PAGE MAKES A VISITOR READ (docs/marketing/site-text-audit.md). Opens each page in a real browser and
// counts, over what is visible in <main> at rest (a closed disclosure's summary in, its body and Tips out): the words, how
// many of them are set under 15px, and the blocks that run past one sentence. The page's longest blocks are listed
// so the worst one is named, not just counted.
//
//   pnpm -C _site/site dev                                  # or any origin serving the site
//   node _site/site/scripts/audit-words.mjs --origin=http://127.0.0.1:4321 / /pricing/ /download/
//   node _site/site/scripts/audit-words.mjs --origin=… --marketing --long   # every marketing route, worst blocks too
//
// Measures; never fails. The copy budgets (src/lib/design/copy-budgets.ts) are what refuses a long string at build.
import { chromium } from "playwright";

const MARKETING = [
    "/", "/features/", "/features/run/", "/features/connect/", "/features/automate/", "/features/review/", "/pricing/",
    "/download/", "/where-it-runs/", "/os/", "/phone/", "/watch/", "/extensions/", "/about/", "/benchmarks/", "/compare/",
    "/compare/cursor/", "/guides/", "/guides/run-multiple-coding-agents-in-parallel/", "/facts/", "/blog/",
];

const args = process.argv.slice(2);
const origin = (args.find((arg) => arg.startsWith("--origin="))?.slice(9) ?? "http://127.0.0.1:4321").replace(/\/$/u, "");
const showLong = args.includes("--long");
const named = args.filter((arg) => arg.startsWith("/"));
const paths = args.includes("--marketing") || named.length === 0 ? [...MARKETING, ...named] : named;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
const rows = [];
for (const path of paths) {
    // A page that fails to load becomes its row's error, so one bad path does not stop the whole table.
    const response = await page.goto(origin + path, { waitUntil: "domcontentloaded", timeout: 90_000 }).catch((error) => error);
    if (response instanceof Error || response === null || !response.ok()) {
        rows.push({ path, error: response instanceof Error ? response.message.split("\n")[0] : response === null ? "no response" : `HTTP ${response.status()}` });
        continue;
    }
    await page.waitForTimeout(400);
    rows.push({
        path,
        ...(await page.evaluate(() => {
            const words = (text) => text.trim().split(/\s+/u).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
            const sentences = (text) => text.trim().split(/[.!?…]["”’)]?\s+(?=\S)/u).filter((part) => words(part) > 2).length;
            const shown = (element) => {
                const style = getComputedStyle(element);
                const box = element.getBoundingClientRect();
                return (
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    box.width > 0 &&
                    box.height > 0 &&
                    element.closest("[popover]:not(:popover-open), details:not([open]) > :not(summary), .sr-only") === null
                );
            };
            const main = document.querySelector("main") ?? document.body;
            let body = 0;
            let small = 0;
            let multi = 0;
            const long = [];
            for (const element of main.querySelectorAll("p, li, dd, td, th, summary, figcaption, blockquote, small")) {
                if (!shown(element) || element.querySelector("p, li, dd, td, th, summary")) {
                    continue;
                }
                const text = (element.innerText ?? "").replace(/\s+/gu, " ").trim();
                const count = words(text);
                if (count === 0) {
                    continue;
                }
                const size = Number.parseFloat(getComputedStyle(element).fontSize);
                body += count;
                if (size < 15) {
                    small += count;
                }
                if (sentences(text) > 1) {
                    multi += 1;
                }
                if (count > 20 || sentences(text) > 1) {
                    long.push({ count, size, text: text.slice(0, 110) });
                }
            }
            long.sort((a, b) => b.count - a.count);
            return { body, small, multi, long: long.slice(0, 5) };
        })),
    });
}
await browser.close();

const pad = (value, width) => String(value).padStart(width);
console.log(`${"page".padEnd(52)} ${pad("words", 6)} ${pad("<15px", 6)} ${pad("multi", 6)}`);
let total = 0;
for (const row of rows) {
    if (row.error !== undefined) {
        console.log(`${row.path.padEnd(52)} ${row.error}`);
        continue;
    }
    total += row.body;
    console.log(`${row.path.padEnd(52)} ${pad(row.body, 6)} ${pad(row.small, 6)} ${pad(row.multi, 6)}`);
    if (showLong) {
        for (const block of row.long) {
            console.log(`    ${pad(block.count, 3)}w ${block.size}px  ${block.text}`);
        }
    }
}
console.log(`${"total".padEnd(52)} ${pad(total, 6)}`);
