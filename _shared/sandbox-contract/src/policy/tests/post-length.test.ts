import { postLength } from "../post-length.js";

const LONG_LINK = `https://intentic.dev/docs/${"a".repeat(200)}`;

test.each<[string, string, number]>([
    ["plain words count a letter each", "Hello, world!", 13],
    ["accents, Greek and Cyrillic are single", "żółć Ωμέγα Привет", 17],
    ["a decomposed accent is the letter it makes", "e\u0301", 1],
    ["Chinese, Japanese and Korean count double", "你好 こんにちは 안녕", 20],
    ["curly quotes and dashes are single", "\u201Cyes\u201D \u2013 it\u2019s", 12],
    ["an emoji is two", "Hello, world! 👋", 16],
    ["a family, a flag, a keycap and a skin tone are one emoji each", "👨‍👩‍👧‍👦🇵🇱1️⃣👍🏽", 8],
    ["a bare copyright sign is text", "© 2026", 6],
    ["a link is 23, long or short", `${LONG_LINK} https://x.com`, 47],
    ["the full stop after a link is not the link's", "See https://intentic.dev/docs.", 28],
    ["a bracket the link never opened closes the sentence", "(https://intentic.dev/docs)", 25],
    ["one it opened is its own", "https://en.wikipedia.org/wiki/Post_(web)", 23],
    ["a link runs into no Japanese", "https://intentic.dev/を", 25],
    ["an address that is no site is text", "http://localhost", 16],
])("weighted: %s", (_, content, length) => {
    expect(postLength(content, "weighted")).toBe(length);
});

test("without a count of its own, a platform is counted by string length", () => {
    expect(postLength(`👋 ${LONG_LINK}`)).toBe(3 + LONG_LINK.length);
});
