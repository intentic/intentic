import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { preferencesIn, sinceTopic } from "./topic.js";

// Where the topic a conversation is on begins, which every session seeded from its record is cut to.

const said = (text: string, run?: string): TranscriptRow => ({ role: "user", text, ...(run === undefined ? {} : { run }) });
const answered = (text: string, run?: string): TranscriptRow => ({ role: "assistant", text, ...(run === undefined ? {} : { run }) });
const started = (why: "topic" | "budget", run?: string, preferences?: string): TranscriptRow => ({
    role: "notice",
    text: "started fresh",
    ...(run === undefined ? {} : { run }),
    noticeCode: { code: "freshStart", params: { why, summarized: false } },
    ...(preferences === undefined ? {} : { notes: [{ title: "Work", text: "w", carries: "work" }, { title: "Preferences", text: preferences, carries: "preferences" }] }),
});

it("is the whole record where no topic was started, whatever else started over", () => {
    const rows = [said("a", "r1"), started("budget", "r1"), answered("b", "r1")];
    expect(sinceTopic(rows)).toEqual(rows);
    expect(preferencesIn(rows)).toBeUndefined();
});

it("begins at the message that opened the last topic, which stands above the row saying so", () => {
    const old = [said("a", "r1"), started("topic", "r1", "old ones"), answered("b", "r1")];
    const last = [said("c", "r2"), started("topic", "r2", "- short answers"), answered("d", "r2"), said("e", "r3"), started("budget", "r3")];
    expect(sinceTopic([...old, ...last])).toEqual(last);
    expect(preferencesIn(last)?.text).toBe("- short answers");
});

it("begins at a subagent's report where that, and no message, opened the topic", () => {
    const report: TranscriptRow = { role: "notice", text: "the report", run: "r2" };
    const last = [report, started("topic", "r2"), answered("d", "r2")];
    expect(sinceTopic([said("a", "r1"), answered("b", "r1"), ...last])).toEqual(last);
});

it("steps back over the opening words alone where rows name no run", () => {
    const last = [said("c"), started("topic"), answered("d")];
    expect(sinceTopic([said("a"), answered("b"), ...last])).toEqual(last);
});
