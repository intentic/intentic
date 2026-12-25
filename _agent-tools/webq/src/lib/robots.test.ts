import { isAllowed, parseRobots } from "./robots.js";

describe("parseRobots", () => {
    it("takes the wildcard group and reads sitemaps and crawl-delay", () => {
        const rules = parseRobots(
            [
                "User-agent: googlebot",
                "Disallow: /google-only",
                "",
                "User-agent: *",
                "Disallow: /private",
                "Crawl-delay: 2",
                "",
                "Sitemap: https://ex.com/sitemap.xml",
            ].join("\n"),
        );
        expect(rules.disallows).toEqual(["/private"]);
        expect(rules.crawlDelayS).toBe(2);
        expect(rules.sitemaps).toEqual(["https://ex.com/sitemap.xml"]);
    });

    it("prefers a group naming webq, on any of its agent lines, over the wildcard and over a name webq merely contains", () => {
        const rules = parseRobots(["User-agent: *", "Disallow: /", "", "User-agent: b", "Disallow: /not-us", "", "User-agent: other", "User-agent: webq", "Disallow: /only-this"].join("\n"));
        expect(rules.disallows).toEqual(["/only-this"]);
    });

    it("combines repeated groups naming webq", () => {
        const rules = parseRobots(
            [
                "User-agent: webq",
                "Disallow: /first",
                "",
                "User-agent: webq",
                "Disallow: /second",
                "Allow: /second/public",
            ].join("\n"),
        );
        expect(rules.disallows).toEqual(["/first", "/second"]);
        expect(rules.allows).toEqual(["/second/public"]);
        expect(isAllowed(rules, "/second/private")).toBe(false);
        expect(isAllowed(rules, "/second/public/page")).toBe(true);
    });
});

describe("isAllowed", () => {
    it("applies longest-match-wins with allow beating disallow on ties", () => {
        const rules = parseRobots(["User-agent: *", "Disallow: /docs", "Allow: /docs/public"].join("\n"));
        expect(isAllowed(rules, "/docs/private")).toBe(false);
        expect(isAllowed(rules, "/docs/public/page")).toBe(true);
        expect(isAllowed(rules, "/other")).toBe(true);
    });

    it("supports * wildcards and $ end anchors", () => {
        const rules = parseRobots(["User-agent: *", "Disallow: /*.pdf$", "Disallow: /tmp/*", "Disallow: /search?q="].join("\n"));
        expect(isAllowed(rules, "/report.pdf")).toBe(false);
        expect(isAllowed(rules, "/report.pdf.html")).toBe(true);
        expect(isAllowed(rules, "/tmp/x/y")).toBe(false);
        // Everything else in a pattern is the character it is.
        expect(isAllowed(rules, "/search?q=x")).toBe(false);
    });

    it("treats an empty disallow as allow-all", () => {
        const rules = parseRobots(["User-agent: *", "Disallow:"].join("\n"));
        expect(isAllowed(rules, "/anything")).toBe(true);
    });
});
