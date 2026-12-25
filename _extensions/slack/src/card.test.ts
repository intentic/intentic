import { renderCard } from "./card.js";

test("what the agent's work quotes cannot break out of its code span or the card's markup", () => {
    const { text, blocks } = renderCard({
        progress: {
            startedAt: 0,
            openedAt: 0,
            opened: { conversationId: "conv-1" },
            steps: [{ id: "1", tool: "Bash", kind: "execute", target: "echo `<!channel>` && rm -rf x", status: "running" }],
            stepCount: 1,
            writing: false,
            ended: false,
        },
        headline: "<origin> & host",
        now: 72_000,
        detail: "steps",
    });
    expect(text).toBe("⚙️ Working · 1m 12s");
    expect(blocks[0]).toMatchObject({ text: { text: "⚙️ *Working* · 1m 12s\n> _&lt;origin&gt; &amp; host_" } });
    expect(blocks[1]).toMatchObject({ elements: [{ text: "▸ Running `echo ˋ&lt;!channel&gt;ˋ &amp;&amp; rm -rf x`" }] });
});
