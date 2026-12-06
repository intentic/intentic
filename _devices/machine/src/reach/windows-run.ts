import { readFile, rm, rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { runBounded } from "@intentic/base/process";
import { homeDir } from "@intentic/local-agent";
import { REACH_CHECK as CHECK, ReachOutcomeSchema, type ReachFixResult, type ReachOutcome } from "@intentic/sandbox-contract/schemas/host-reach";
import { z } from "zod";
import { elevatedScriptCommand, ELEVATED_TIMEOUT_MS, runAsAdministrator } from "../admin/elevated.js";
import type { ServiceLink } from "../device/remote/remoted-service.js";
import { adminInvocation, realAdminRunSeams } from "../device/tools/admin/admin-run.js";
import { POWERSHELL_FLAGS } from "../environments/crossing.js";
import { realPowerIo, stayOn } from "../power/apply.js";
import { encodedCommand, type PowerSettingKey } from "../power/windows-reading.js";
import { planStayOn } from "../power/writes.js";
import type { ReachWork } from "./reach-plan.js";
import { uacReachScript } from "./windows-fix-script.js";
import { prepareReachDirectory } from "./windows-password.js";

const PS = "powershell.exe";
const SHORT_TIMEOUT_MS = 30_000;
const outcomesSchema = z.array(ReachOutcomeSchema);

const entries = (ids: readonly string[], results: readonly ReachOutcome[] | undefined, failure: string): ReachOutcome[] =>
    ids.map((id) => results?.find((answer) => answer.id === id) ?? { id, done: false, error: failure });

const noResult = (work: ReachWork, error: string, elevation: ReachFixResult["elevation"] = "none", declined = false): ReachFixResult => ({
    outcomes: entries(work.admin, undefined, error),
    ...(elevation === undefined ? {} : { elevation }),
    declined,
});

const privatePowerShell = async (script: string, input?: Buffer) =>
    await runBounded(PS, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(script)], { timeoutMs: SHORT_TIMEOUT_MS, input });

export const runWindowsUser = async (work: ReachWork, log: ServiceLink["log"]): Promise<ReachOutcome[]> => {
    const sleep = work.user.includes(CHECK.sleep);
    const lid = work.user.includes(CHECK.lid);
    const keys: PowerSettingKey[] = [...(sleep ? (["standbyIdle", "hibernateIdle"] as const) : []), ...(lid ? (["lidAction"] as const) : [])];
    const powerIds = work.user.filter((id) => id === CHECK.sleep || id === CHECK.lid);
    const scriptIds = work.user.filter((id) => id !== CHECK.sleep && id !== CHECK.lid);
    const outcomes: ReachOutcome[] = [];
    if (keys.length > 0) {
        try {
            const result = await stayOn(realPowerIo, log, (reading) =>
                planStayOn(
                    reading,
                    keys.filter((key) => key !== "lidAction" || reading.lid === true),
                    true,
                ),
            );
            for (const id of powerIds) {
                const why = result.failed.find(({ write }) => (id === CHECK.lid) === (write.setting === "lidAction"))?.why ?? result.activateFailed;
                outcomes.push(why === undefined ? { id, done: true } : { id, done: false, error: why });
            }
        } catch {
            outcomes.push(...entries(powerIds, undefined, "Windows could not read or save the power settings for this change."));
        }
    }
    if (work.userScript !== undefined) {
        const result = await privatePowerShell(work.userScript);
        const parsed = result.exitCode === 0 ? parseJsonWith(result.stdout.text.trim(), outcomesSchema) : undefined;
        outcomes.push(...entries(scriptIds, parsed, "Windows could not change this user's settings."));
    }
    return outcomes;
};

type ServiceAttempt = "prompt" | "ran" | "refused";
const tryService = async (script: string, grant: string, log: ServiceLink["log"]): Promise<ServiceAttempt> => {
    const seams = realAdminRunSeams(log);
    const run = await adminInvocation(seams, { command: PS, args: [...POWERSHELL_FLAGS, script] }, homeDir(), grant).catch(() => {
        log("The lock screen service client is unavailable. The change needs a Windows administrator prompt.");
        return undefined;
    });
    if (run === undefined) {
        return "prompt";
    }
    try {
        await runBounded(run.command, run.args, { timeoutMs: ELEVATED_TIMEOUT_MS });
        const status = await seams.readStatus(run.status);
        if (status?.ran === false && ["not-installed", "untrusted", "outdated"].includes(status.reason)) {
            return "prompt";
        }
        return status?.ran === true ? "ran" : "refused";
    } finally {
        await rm(run.status, { force: true }).catch(() => log("Could not remove the temporary administrator status file."));
    }
};

export const runWindowsAdmin = async (work: ReachWork, link: ServiceLink, grant?: string, password?: string): Promise<ReachFixResult> => {
    const script = work.answer.adminCommand;
    if (script === undefined) {
        return { outcomes: [], elevation: "none" };
    }
    const secretFile = work.answer.needsPassword ? work.passwordPath : undefined;
    const secret = secretFile === undefined || password === undefined ? undefined : Buffer.from(password, "utf8");
    try {
        const setup = prepareReachDirectory(work.resultPath, secretFile, work.userSid);
        const prepared = await privatePowerShell(setup, secret).finally(() => secret?.fill(0));
        if (prepared.exitCode !== 0) {
            return noResult(work, "Windows could not prepare a private folder for this change.");
        }
        const attempt = grant === undefined ? "prompt" : await tryService(script, grant, link.log);
        if (attempt === "refused") {
            return noResult(work, "The lock screen and admin prompts service did not confirm that the administrator command ran.");
        }
        const elevation = attempt === "ran" ? "service" : "prompt";
        if (attempt === "prompt") {
            link.log("Asking for an administrator's approval to change remote reachability settings.");
            const prompt = await runAsAdministrator(elevatedScriptCommand(uacReachScript(script)));
            if (prompt.kind === "declined") {
                return noResult(work, "Windows administrator approval was declined.", elevation, true);
            }
            if (prompt.kind === "unstarted") {
                return noResult(work, prompt.why);
            }
        }
        const result = await readFile(work.resultPath, "utf8").then(
            (json) => parseJsonWith(json.trim(), outcomesSchema),
            () => undefined,
        );
        return { outcomes: entries(work.admin, result, "The administrator command did not report a result."), elevation };
    } catch {
        // Several failures can include process output. Only return the fixed error and the script's structured outcomes.
        return noResult(work, "Windows could not complete the administrator changes.");
    } finally {
        if (secretFile !== undefined) {
            await rm(secretFile, { force: true }).catch(() => link.log("Could not remove the encrypted temporary password file."));
        }
        await rm(work.resultPath, { force: true }).catch(() => link.log("Could not remove the temporary reachability result file."));
        await rmdir(dirname(work.resultPath)).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") {
                link.log("Could not remove the temporary reachability folder.");
            }
        });
    }
};
