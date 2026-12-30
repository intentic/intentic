// WHAT THE CARD SAYS OF A DEVICE'S FAILED REBUILD OR APPLY. The machine agent says a failed `ic` run as its own sentence,
// a blank line, then every line ic printed on the way (tools/sandboxes.ts swapSandbox). For a rebuild or a live apply that
// is the whole docker build, thousands of characters, with ic's reason last: on shinobi-society (2026-12-13) the
// Environment card showed a screen of build steps and never reached the reason. The card keeps the sentence and ic's stop
// block (its `error:` line with the `problem:` and `fix:` lines under it); without one, the last lines ic printed. A
// failure of one paragraph (a refusal, a lost device) is kept whole. The daemon's log keeps the failure as it came.

// ic's stop block in plain mode (ui.blood `error`), and as older binaries and the runner flow print it.
const STOP = /^(?:intentic: )?error: /u;
// What stands in for a stop block when ic printed none (a crash, a killed run): its last lines.
const TAIL_LINES = 6;

export const failureForCard = (failure: string): string => {
    const split = /\r?\n\r?\n/u.exec(failure);
    if (split === null) {
        return failure;
    }
    const sentence = failure.slice(0, split.index).trim();
    const lines = failure
        .slice(split.index + split[0].length)
        .split(/\r?\n/u)
        .map((line) => line.trimEnd());
    const stop = lines.findLastIndex((line) => STOP.test(line));
    const kept =
        stop >= 0
            ? lines.slice(stop).map((line, at) => (at === 0 ? line.replace(STOP, "") : line))
            : lines.filter((line) => line.trim() !== "").slice(-TAIL_LINES);
    const said = kept.join("\n").trim();
    return said === "" ? sentence : `${sentence}\n\n${said}`;
};
