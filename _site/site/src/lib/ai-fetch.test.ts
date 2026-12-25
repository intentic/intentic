import { aiFetchBatch, aiFetchOf } from "./ai-fetch";

const kindOf = (agent: string, path: string) => aiFetchOf(agent, path, 200, undefined)?.kind;

it.each([
    ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot", "ChatGPT-User"],
    ["Mozilla/5.0 (compatible; ClaudeBot/1.0; +https://www.anthropic.com/)", "ClaudeBot"],
    ["CCBot/2.0 (https://commoncrawl.org/faq/)", "CCBot"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", undefined],
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", undefined],
    ["", undefined],
])("counts %s as %s", (userAgent, agent) => {
    expect(aiFetchOf(userAgent, "/", 200, undefined)?.agent).toBe(agent);
});

it("counts pages, Markdown mirrors, llms files and robots.txt, and no assets", () => {
    const paths = ["/", "/pricing", "/compare/conductor.md", "/llms-full.txt", "/robots.txt", "/favicon.svg", "/_astro/index.css"];
    expect(paths.map((path) => kindOf("GPTBot/1.2", path))).toEqual(["page", "page", "markdown", "llms", "robots", undefined, undefined]);
});

it("sends an assistant's read with no person profile, and Cloudflare's category only when it has one", () => {
    const sent = (category: string | undefined) => {
        const fetched = aiFetchOf("Claude-User/1.0", "/facts/", 200, category);
        return fetched && aiFetchBatch("key", "https://intentic.dev", fetched, new Date("2026-10-19T12:00:00Z")).batch[0];
    };
    expect(sent("")).toMatchObject({ event: "site_ai_fetch", distinct_id: "ai-Claude-User", properties: { $process_person_profile: false } });
    expect(sent("")?.properties).not.toHaveProperty("verified_bot_category");
    expect(sent("AI Crawler")?.properties).toHaveProperty("verified_bot_category", "AI Crawler");
});
