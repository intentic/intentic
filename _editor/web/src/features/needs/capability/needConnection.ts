import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import { noticeFrom } from "@intentic/ui/async";
import { sandboxScopeGuard } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { buildConfig, cleanName, formComplete, type FormValues } from "../../../models/capabilities/form";
import { askedService, askService, CheckRefused, checksFirst, type ConnectRun, followApply } from "../../../models/capabilities/connect/connectRun";
import { keyRequestScope } from "../../../models/capabilities/keyRequest";
import { sshKeyScope } from "../../../models/capabilities/sshKey";
import type { probeCapability, useCapabilities } from "../../../models/capabilities/useCapabilities";
import { dismissOperation, operationsUnder } from "../../../workbench/operations/operations";
import type { useNeedAnswer } from "../needAnswer";
import { afterSignIn } from "../needForm";

interface Connection {
    readonly tile: CapabilityCatalogEntry | undefined;
    readonly name: string;
    readonly values: FormValues;
    readonly title: string;
    readonly answer: ReturnType<typeof useNeedAnswer>[`answer`];
    readonly accept: () => Promise<unknown>;
    readonly add: ReturnType<typeof useCapabilities>[`add`];
    readonly apply: () => Promise<void>;
    // How the tile's service is asked whether it takes the answers, and what asks it; without them it is not asked.
    readonly contribution?: CapabilityContribution | undefined;
    readonly ask?: typeof probeCapability;
    // The service already said no, and the reader wants it saved all the same.
    readonly anyway?: boolean;
}

// The answer is the same whether a provider or the Connect button finished the form. Only the install's output
// belongs in the shared ledger. The grant stays in the closure and goes straight to the connection.
// The service is asked before the need is accepted (2026-12-23): a token it refuses leaves the need open and the form as
// it was typed, where it used to be stored, called connected, and found out by the agent's first call.
export const connectNeed = async ({ tile, name, values, title, answer, accept, add, apply, contribution, ask, anyway }: Connection): Promise<boolean> => {
    if (tile === undefined || !formComplete(tile, values, name)) {
        return false;
    }
    const input = { id: cleanName(name), kind: tile.kind, config: buildConfig(tile, values) };
    const current = sandboxScopeGuard();
    const failed = t(`needs.capability.couldNotConnect`);
    const checks = ask !== undefined && anyway !== true && checksFirst(tile.kind, contribution);
    let run: ConnectRun = { id: input.id, adding: true, service: askedService(tile, values), checks, step: checks ? `check` : `apply` };
    const ended = await answer({
        what: t(`needs.capability.connecting`, { name: title }),
        tag: `connect`,
        progress: run,
        failed: (caught) =>
            caught instanceof CheckRefused
                ? { tone: `danger`, title: t(`capabilities.connectSteps.couldNotConnect`, { service: run.service }), detail: caught.message }
                : noticeFrom(caught, failed),
        task: async (report) => {
            if (checks) {
                const said = await askService(input, ask);
                run = { ...run, checks: said !== undefined, who: said?.who, step: `apply` };
                report.progress(run);
                if (!current()) {
                    throw new Error(failed);
                }
            }
            await accept();
            if (!current()) {
                throw new Error(failed);
            }
            await add(input, followApply(report, run));
            // Once installed, the original daemon can settle the need itself if the reader switched sandbox.
            if (current()) {
                await apply();
            }
            if (current()) {
                for (const made of [...operationsUnder(sshKeyScope(tile.id)), ...operationsUnder(keyRequestScope(tile.id))]) {
                    dismissOperation(made.key);
                }
            }
        },
    });
    return ended?.state === `done`;
};

// Captured by the sign-in at the press. Restoring a field on another card never starts a second connect.
export const prepareNeedSignIn = (connection: Connection, key: string | undefined) => {
    const current = sandboxScopeGuard();
    const before = { ...connection.values };
    return async (patch: FormValues): Promise<boolean> => {
        if (!current() || key === undefined || connection.tile === undefined) {
            return false;
        }
        const values = { ...before, ...patch };
        const complete = formComplete(connection.tile, values, connection.name);
        return afterSignIn(patch[key] ?? ``, before[key], complete) === `connect` && connectNeed({ ...connection, values });
    };
};
