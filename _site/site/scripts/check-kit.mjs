import assert from "node:assert/strict";
import { resolve } from "node:path";
import { dev } from "astro";

// Only dev renders /kit/. Astro can stream a 200 before a later component rejects its copy.
const sections = ["automations", "access", "tokens", "budgets", "glyphs", "tips", "heads", "grounds", "tiles", "stats", "flows"];
const host = "127.0.0.1";
const server = await dev({ root: resolve(import.meta.dirname, ".."), logLevel: "error", server: { host, port: 0 } });
const render = async (path) => {
    const response = await fetch(`http://${host}:${server.address.port}${path}`, { signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200, `${path} did not load`);
    return response.text();
};

try {
    const [html, features, home] = await Promise.all([render("/kit/"), render("/features/"), render("/")]);
    for (const section of sections) {
        assert.ok(html.includes(`id="kit-${section}"`), `/kit/ did not render the ${section} section`);
    }
    const examples = html.slice(html.indexOf('id="kit-automations"'), html.indexOf('id="kit-tokens"'));
    const compactFlow = /<figure\b[^>]*data-kit-flow[^>]*data-size="sm"/;
    const fullFlow = /<figure class="am"/;
    const accessMap = /<figure\b[^>]*\bdata-map[\s=>]/;
    assert.match(features, compactFlow);
    assert.match(home, fullFlow);
    assert.match(home, accessMap);
    assert.match(examples, compactFlow);
    assert.match(examples, fullFlow);
    assert.match(examples, accessMap);
    for (const source of ["GitHub · GitLab", "Sentry", "Stripe", "any IMAP inbox", "Discord · Slack", "cron"]) {
        assert.ok(examples.includes(source), `Automations lost its ${source} source`);
    }
    for (const explanation of ["No check? The event starts a session directly.", "exit 0", "anything else", "Run skipped", "No agent turn, nothing spent."]) {
        assert.ok(examples.includes(explanation), `Automations lost the explanation: ${explanation}`);
    }
    assert.ok(!examples.includes("@keyframes am-"), "The full Automation figure must use the complete still view, not a private motion loop");
    // The map is an answer before anyone touches it: its resting way in is lit in the HTML, caption and card alike.
    const resting = /<figure\b[^>]*\bdata-rest="(who:[^"]+)"/.exec(home)?.[1];
    assert.ok(resting !== undefined, "The access map lost its resting focus");
    assert.match(home, new RegExp(`data-map-cap="${resting}" data-on="true"`), "The access map's resting caption is not shown without the script");
    assert.match(home, new RegExp(`data-map-focus="${resting}"[^>]*data-shown="true"`), "The access map's resting way in is not lit without the script");
    assert.match(home, /data-lit="through"/, "The access map no longer marks reach only through a role");
    assert.match(examples, /<img\b[^>]*shot-dark/);
    assert.match(examples, /<img\b[^>]*shot-light/);
    const lastSection = html.slice(html.indexOf('id="kit-flows"'), html.indexOf("</main>"));
    assert.match(lastSection, /<figure\b[^>]*\bdata-kit-flow\b/, "/kit/ is missing its final Flow examples");
    assert.ok(html.includes("</main>") && html.includes("</html>"), "/kit/ stopped before the end of the page");
    console.log(`Design kit rendered all ${sections.length} sections.`);
} finally {
    await server.stop();
}
