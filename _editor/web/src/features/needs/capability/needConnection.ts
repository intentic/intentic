import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { sandboxScopeGuard } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { buildConfig, cleanName, formComplete, type FormValues } from "../../../models/capabilities/form";
import { keyRequestScope } from "../../../models/capabilities/keyRequest";
import { sshKeyScope } from "../../../models/capabilities/sshKey";
import type { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { dismissOperation, operationsUnder, type OperationReport } from "../../../workbench/operations/operations";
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
}

export const heard =
    (report: OperationReport) =>
    (frame: Record<string, unknown>): void => {
        const message = frame[`message`];
        if (typeof message === `string` && frame[`kind`] !== `error`) {
            report.line(message);
        }
    };

// The answer is the same whether a provider or the Connect button finished the form. Only the install's output
// belongs in the shared ledger. The grant stays in the closure and goes straight to the connection.
export const connectNeed = async ({ tile, name, values, title, answer, accept, add, apply }: Connection): Promise<boolean> => {
    if (tile === undefined || !formComplete(tile, values, name)) {
        return false;
    }
    const input = { id: cleanName(name), kind: tile.kind, config: buildConfig(tile, values) };
    const current = sandboxScopeGuard();
    const failed = t(`needs.capability.couldNotConnect`);
    const ended = await answer({
        what: t(`needs.capability.connecting`, { name: title }),
        tag: `connect`,
        failed,
        task: async (report) => {
            await accept();
            if (!current()) {
                throw new Error(failed);
            }
            await add(input, heard(report));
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
