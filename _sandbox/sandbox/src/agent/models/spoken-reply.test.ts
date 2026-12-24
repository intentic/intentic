import { spokenReplyPrompt } from "./spoken-reply.js";

test("a long reply keeps its opening and its end, where it asks", () => {
    const reply = `OPENING ${"middle ".repeat(3_000)} ENDING?`;
    const prompt = spokenReplyPrompt({ reply, asked: undefined, language: "en" });
    expect(prompt).toContain("OPENING");
    expect(prompt).toContain("ENDING?");
    expect(prompt.length).toBeLessThan(8_000);
    expect(prompt).not.toContain("<asked>");
});
