import { MAIN_MOVED_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { TURN_CHECKS_SOURCE } from "../../turn-checks.js";
import { closingOf } from "../settle/turn-closing.js";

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
