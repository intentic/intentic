import { MAIN_MOVED_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import { CONTINUATION_NOTE, RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { TURN_CHECKS_SOURCE } from "../../turn-checks.js";
import { closingOf, settledOf } from "../settle/turn-closing.js";

/* What a child's report carries. 2026-10-17: six children answered the end-of-turn checks (findings that were their
   siblings' work), and the answer reached their parent as the whole report. */

const said = (text: string): TranscriptRow => ({ role: "assistant", text });
const notice = (source: string): TranscriptRow => ({ role: "notice", text: "said back", agentNotice: { level: "info", source } });
const CHECKED = notice(TURN_CHECKS_SOURCE);

test.each<[string, TranscriptRow[], string]>([
    ["nothing said back reports its last prose", [said("first"), said("WS3 done.")], "WS3 done."],
    ["no prose reports nothing", [], ""],
    ["no answer to the checks reports what it had said", [said("WS3 done."), CHECKED], "WS3 done."],
    ["nothing said before the checks reports the answer", [CHECKED, said("fixed two of them")], "fixed two of them"],
    [
        "a moved main line and the checks said back reports first, then each answer in order",
        [said("Done: two files."), notice(MAIN_MOVED_SOURCE), said("Rebased."), CHECKED, said("No findings are mine.")],
        "Done: two files.\n\nOn the main line that moved: Rebased.\n\nOn the end-of-turn checks: No findings are mine.",
    ],
])("a turn with %s", (_, rows, closing) => {
    expect(closingOf(rows)).toBe(closing);
});

const PERSON = { kind: "person", email: "ann@example.test" } as const;
const ENDED = { run: "r1", failure: undefined, stopped: false, rerun: undefined };
const row = (text: string, extra: Partial<TranscriptRow> = {}): TranscriptRow => ({ role: "user", text, ...extra });
const written = (input: Partial<Parameters<typeof settledOf>[0]>, rows: TranscriptRow[]) =>
    settledOf({ conversationId: "c1", prompt: "", ...input }, rows, ENDED).said;

describe("what people wrote to a turn", () => {
    test("is the message that opened it and any said into it, whoever opened it", () => {
        expect(written({ speaker: PERSON, prompt: "Yes" }, [row("Yes", { speaker: PERSON }), row("Done.", { role: "assistant" }), row("And B too", { speaker: PERSON })])).toBe("Yes\n\nAnd B too");
        expect(written({ speaker: { kind: "sandbox" }, prompt: "CI passed" }, [row("CI passed", { speaker: { kind: "sandbox" } }), row("Yes, do it", { speaker: PERSON })])).toBe("Yes, do it");
    });

    test("is what it was sent with, where the sandbox sent it again and drew no message", () => {
        expect(written({ speaker: PERSON, prompt: "Yes" }, [row("Done.", { role: "assistant" })])).toBe("Yes");
    });

    test("keeps the original reply ahead of a steer on restart, without treating the restart or Continue note as an answer", () => {
        const prompt = withResumeNote("Do this too:\n- Fix the meters", RESUME_NOTES.restart);
        expect(written({ speaker: PERSON, prompt }, [notice("restart"), row("And the helper", { speaker: PERSON })])).toBe(
            "Do this too:\n- Fix the meters\n\nAnd the helper",
        );
        expect(written({ speaker: PERSON, prompt: CONTINUATION_NOTE }, [notice("continued")])).toBeUndefined();
    });

    test("is nothing where only the sandbox or the app wrote", () => {
        expect(written({ speaker: { kind: "sandbox" }, prompt: "CI passed" }, [row("CI passed", { speaker: { kind: "sandbox" } })])).toBeUndefined();
        expect(written({ speaker: PERSON, errand: "ci-fix", prompt: "Fix main" }, [row("Fix main", { speaker: PERSON, errand: "ci-fix" })])).toBeUndefined();
    });
});

test("a turn that ran a tool is told apart from one that only answered", () => {
    const worked = (rows: TranscriptRow[]) => settledOf({ conversationId: "c1", prompt: "" }, rows, ENDED).worked;
    expect(worked([said("Nothing left to do.")])).toBeUndefined();
    expect(worked([{ ...said("Looking."), tools: [{ id: "t1", name: "Bash", category: "execute", status: "completed" }] }, said("Done.")])).toBe(true);
});
