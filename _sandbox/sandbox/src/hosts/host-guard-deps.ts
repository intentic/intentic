import type { SafetyVerdict } from "@intentic/sandbox-contract/policy/safety-policy";
import type { judgeCommand } from "../agent/tools/command-judge.js";
import type { AskDeps } from "../guard/ask-person.js";

// What the device gates (host-command-guard.ts, host-restart-guard.ts) take from above the host layer: how a person is
// asked in a call's live turn, the safety judge, and what is in flight in this sandbox. app.ts fills it where it mounts the
// host peer, so hosts/ imports none of conversations/, agent/ or bootstrap/.
export interface HostGuardDeps {
    readonly asks: AskDeps;
    /**
     * What a restart of this sandbox would cut now, by the name the board or the run shows it under, leaving out the
     * conversation named (the caller's own turn). The one answer to "is it busy?" (bootstrap/working-now.ts, "restart").
     */
    readonly working: (except: string | undefined) => readonly string[];
    /** The safety judge's verdict on one program (agent/tools/command-judge.ts). */
    readonly judge: (input: Parameters<typeof judgeCommand>[2], signal: AbortSignal) => Promise<SafetyVerdict>;
    /**
     * Asks the next boot to run again the turns the coming restart cuts, whatever autoResumeOnRestart says
     * (system/restart-resume.ts): a restart the owner's guardrails let through unasked resumes what it stopped.
     */
    readonly resumeAfterRestart: (at: number) => Promise<void>;
}
