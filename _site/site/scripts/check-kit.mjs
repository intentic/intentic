import assert from "node:assert/strict";
import { resolve } from "node:path";
import { dev } from "astro";

// Only dev renders /kit/. Astro can stream a 200 before a later component rejects its copy.
const sections = ["automations", "access", "tokens", "budgets", "glyphs", "drawings", "tips", "heads", "grounds", "tiles", "stats", "flows"];
const host = "127.0.0.1";
const server = await dev({ root: resolve(import.meta.dirname, ".."), logLevel: "error", server: { host, port: 0 } });
// Ends a server that hangs, and judges no page's speed: the first renders compile the site cold, which on a runner
// carrying six jobs has taken over 30 s a page, and a script's failure is one the CI gate never re-runs alone.
const deadline = AbortSignal.timeout(5 * 60_000);
const render = async (path) => {
    const response = await fetch(`http://${host}:${server.address.port}${path}`, { signal: deadline });
    assert.equal(response.status, 200, `${path} did not load`);
    return response.text();
};

try {
    const [html, hub, home, about, architecture, automations] = await Promise.all(
        ["/kit/", "/where-it-runs/", "/", "/about/", "/docs/architecture/", "/docs/automations/"].map(render),
    );
    for (const section of sections) {
        assert.ok(html.includes(`id="kit-${section}"`), `/kit/ did not render the ${section} section`);
    }
    const examples = html.slice(html.indexOf('id="kit-automations"'), html.indexOf('id="kit-tokens"'));
    const compactFlow = /<figure\b[^>]*data-kit-flow[^>]*data-size="sm"/;
    const fullFlow = /<figure class="am"/;
    const accessMap = /<figure\b[^>]*\bdata-map[\s=>]/;
    // The home page answers with its own two drawings and the access map; the automation machine is explained in the docs.
    assert.match(home, /<figure class="day"/);
    assert.match(home, /<figure class="review"/);
    assert.match(home, accessMap);
    assert.match(automations, fullFlow);
    assert.match(examples, compactFlow);
    assert.match(examples, fullFlow);
    assert.match(examples, accessMap);
    for (const source of ["GitHub · GitLab", "Sentry", "Stripe", "any IMAP inbox", "Discord · Slack", "cron"]) {
        assert.ok(examples.includes(source), `Automations lost its ${source} source`);
    }
    for (const explanation of [
        "No check: every event starts a session.",
        "exit 0",
        "anything else",
        "Run skipped",
        "Recorded, with nothing spent.",
    ]) {
        assert.ok(examples.includes(explanation), `Automations lost the explanation: ${explanation}`);
    }
    assert.ok(!examples.includes("@keyframes am-"), "The full Automation figure must use the complete still view, not a private motion loop");
    // The map is an answer before anyone touches it: its resting way in is lit in the HTML, caption and card alike.
    const resting = /<figure\b[^>]*\bdata-rest="(who:[^"]+)"/.exec(home)?.[1];
    assert.ok(resting !== undefined, "The access map lost its resting focus");
    assert.match(home, new RegExp(`data-map-cap="${resting}" data-on="true"`), "The access map's resting caption is not shown without the script");
    assert.match(
        home,
        new RegExp(`data-map-focus="${resting}"[^>]*data-shown="true"`),
        "The access map's resting way in is not lit without the script",
    );
    assert.match(home, /data-lit="through"/, "The access map no longer marks reach only through a role");
    assert.match(examples, /<img\b[^>]*shot-dark/);
    assert.match(examples, /<img\b[^>]*shot-light/);
    // The trust claims have one source: the home page's ledger and /about/'s tiles link to the same evidence, in order,
    // and neither repeats the corner treatment on its rows or tiles.
    const band = (page, marker) => page.slice(page.indexOf(marker), page.indexOf("</section>", page.indexOf(marker)));
    const hrefs = (part, className) =>
        [...part.matchAll(new RegExp(`<a\\b[^>]*class="${className}"[^>]*>`, "g"))].map((tag) => /href="([^"]+)"/.exec(tag[0])?.[1]);
    const homeTrust = band(home, 'id="trust"');
    const aboutTrust = band(about, 'id="claims-heading"');
    const homeEvidence = hrefs(homeTrust, "trust-evidence");
    assert.equal(homeEvidence.length, 3, "The home page's trust band lost a claim or its evidence link");
    assert.deepEqual(
        hrefs(aboutTrust, "kit-tile-link kit-tile-action"),
        homeEvidence,
        "/about/ and the home page link the trust claims to different evidence",
    );
    for (const [name, part] of [
        ["home trust band", homeTrust],
        ["/about/ claims", aboutTrust],
    ]) {
        assert.ok(!part.includes('class="corner'), `The ${name} repeats the corner treatment on its rows or tiles`);
    }
    // PageHero's head is SectionHead: its eyebrow and h1 render on the pages that use it.
    for (const [name, page] of [
        ["/about/", about],
        ["/where-it-runs/", hub],
    ]) {
        const hero = band(page, 'class="page-hero');
        assert.match(hero, /class="eyebrow kit-head-eyebrow"[^>]*>[^<]+</, `${name} lost its page head's eyebrow`);
        assert.match(hero, /<h1 class="display kit-head-heading"/, `${name} lost its page head's h1`);
    }
    // The page families on the kit's parts (DESIGN.md, "Actions" and "Materials and depth"): every head a PageHero, no
    // corners on a repeated tile, the download button still narrowed by the page's script, every set ending on PageNext.
    const [pricing, download, cloud, ownServer, compareIndex, guidesIndex] = await Promise.all(
        ["/pricing/", "/download/", "/cloud/", "/server/", "/compare/", "/guides/"].map(render),
    );
    const firstOf = (page, prefix) => new RegExp(`href="(${prefix}[a-z0-9-]+/)"`).exec(page)?.[1];
    const [comparison, guide] = await Promise.all(
        [firstOf(compareIndex, "/compare/"), firstOf(guidesIndex, "/guides/")].map((path) => {
            assert.ok(path !== undefined, "An index lost the links to its pages");
            return render(path);
        }),
    );
    for (const [name, page] of [
        ["/pricing/", pricing],
        ["/download/", download],
        ["/cloud/", cloud],
        ["/server/", ownServer],
        ["a comparison", comparison],
        ["a guide", guide],
    ]) {
        assert.match(band(page, 'class="page-hero'), /<h1 class="display kit-head-heading"/, `${name} no longer opens on PageHero`);
    }
    const main = (page) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));
    assert.ok(!main(pricing).includes('class="corner'), "/pricing/ repeats the corner treatment on its tiles");
    assert.match(main(pricing), /class="faq-item/, "/pricing/'s questions are no longer the FAQ ledger");
    for (const condition of ["no card", "awake hours a month", "removed after"]) {
        assert.ok(pricing.includes(condition), `/pricing/ lost a visible condition: ${condition}`);
    }
    assert.match(download, /data-hero-cta[^>]*data-targets="[^"]*windows[^"]*linux[^"]*macos/, "/download/'s button lost its per-system targets");
    for (const [name, page, label] of [
        ["a comparison", comparison, "Next comparison"],
        ["a guide", guide, "Next guide"],
    ]) {
        assert.ok(page.includes(`aria-label="${label}"`), `${name} no longer ends on PageNext`);
    }
    // THE GROUNDS' RHYTHM (DESIGN.md, "Grounds"; docs/marketing/site-visual-audit.md): read from each band's
    // `data-ground`. A wall never follows a wall, a page has at most one lamp and its neighbours are quiet, the plate
    // opens and closes a page and nowhere else, and no wall is left on a band that does not say it is one.
    const benchmarks = await render("/benchmarks/");
    for (const [name, page] of [
        ["/", home],
        ["/about/", about],
        ["/pricing/", pricing],
        ["/download/", download],
        ["/benchmarks/", benchmarks],
        ["/cloud/", cloud],
        ["/server/", ownServer],
        ["/where-it-runs/", hub],
    ]) {
        const bandTags = [...main(page).matchAll(/<section\b[^>]*>/g)].map((tag) => tag[0]);
        const grounds = bandTags.map((tag) => /data-ground="(\w+)"/.exec(tag)?.[1]).filter((ground) => ground !== undefined);
        const rhythm = grounds.join(" → ");
        assert.ok(grounds.length > 0, `${name} has no band that names its ground`);
        grounds.forEach((ground, index) => {
            const [before, after] = [grounds[index - 1], grounds[index + 1]];
            if (ground === "wall") {
                assert.notEqual(after, "wall", `${name} runs two walls together: ${rhythm}`);
            }
            if (ground === "lamp") {
                assert.ok(![before, after].includes("wall") && ![before, after].includes("lamp"), `${name} crowds its lamp: ${rhythm}`);
            }
            if (ground === "plate") {
                assert.ok(index === 0 || index === grounds.length - 1, `${name} has a plate mid-page: ${rhythm}`);
            }
        });
        assert.ok(grounds.filter((ground) => ground === "lamp").length <= 1, `${name} lights more than one lamp: ${rhythm}`);
        const walls = (main(page).match(/<div class="wall"/g) ?? []).length;
        assert.equal(walls, grounds.filter((ground) => ground === "wall").length, `${name} has a wall on a band that is not a wall: ${rhythm}`);
    }
    assert.ok(!/<footer\b[\s\S]*?<div class="wall"/.test(home), "The footer is the shadow step, not a lit band");
    const lastSection = html.slice(html.indexOf('id="kit-flows"'), html.indexOf("</main>"));
    assert.match(lastSection, /<figure\b[^>]*\bdata-kit-flow\b/, "/kit/ is missing its final Flow examples");
    assert.ok(html.includes("</main>") && html.includes("</html>"), "/kit/ stopped before the end of the page");
    // The docs' maps: drawn complete in the HTML, their sentence beside them for readers and the Markdown mirror.
    const architectureMap = /<figure\b[^>]*class="arch"[\s\S]*?<\/figure>/;
    // Architecture & security draws both: the system map, then the sandboxing boxes it absorbed (2026-12-21).
    for (const page of [architecture]) {
        const map = architectureMap.exec(page)?.[0] ?? "";
        for (const label of ["Your browser", "private tunnel", "sign in", "announces its URL", "intentic platform", "Automations"]) {
            assert.ok(map.includes(label), `The architecture map lost its label: ${label}`);
        }
        assert.match(map, /<figcaption class="sr-only"[^>]*>[^<]*private tunnel/u, "The architecture map lost its text alternative");
    }
    const boxes = /<figure\b[^>]*class="sb"[\s\S]*?<\/figure>/.exec(architecture)?.[0] ?? "";
    for (const label of ["acme-shop", "ffmpeg", "support/", "its own branch", "Nothing crosses"]) {
        assert.ok(boxes.includes(label), `The four boxes lost their label: ${label}`);
    }
    assert.match(boxes, /<figcaption class="sr-only"/u, "The four boxes lost their text alternative");
    // The docs pages drawn scene by scene: every picture renders, named, and none of the drawing it replaced is left.
    for (const [path, pictures] of [
        ["/docs/between-sandboxes/", 8],
        ["/docs/network/", 23],
    ]) {
        const page = await render(path);
        const figures = page.match(/<figure\b[^>]*class="docs-figure\b[^>]*>/g) ?? [];
        assert.equal(figures.length, pictures, `${path} drew ${figures.length} of its ${pictures} pictures`);
        assert.ok(
            figures.every((figure) => /\baria-label="[^"]+"/.test(figure)),
            `${path} has a picture without a name`,
        );
        assert.ok(!/\bclass="(?:nw|bs)[ -]/.test(page), `${path} still renders the drawing it replaced`);
    }
    console.log(`Design kit rendered all ${sections.length} sections; the docs' maps and scenes rendered whole.`);
} finally {
    await server.stop();
}
