import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { updateRunner, useRunners } from "../../../../models/sandbox/devices/useRunners";
import { operationsUnder, startOperation } from "../../../../workbench/operations/operations";

// "Update" on the composer's strip, where a runner's build is too old for the draft's sign-in: the same relayed update the
// Devices card's button sends. It takes minutes and the runner is away for them, so the run is the session's rather than
// this strip's: every draft open reads the same one, and it goes on with the chat closed. The daemon keeps new work off
// the runner until it is back (runners/fleet/runner-drain.ts).

const SCOPE = `devices/runner-update`;
const keyOf = (id: string): string => `${SCOPE}/${id}`;

export type RunnerUpdateState =
    | { readonly runner: string; readonly name: string; readonly kind: `running` }
    // Over, with what to say while the runner still cannot take the draft: what went wrong, or that nothing newer is out.
    | { readonly runner: string; readonly name: string; readonly kind: `ended`; readonly text: string };

export const useRunnerUpdate = () => {
    const { runners, refetch } = useRunners();
    const access = useAccess();

    const last = computed((): RunnerUpdateState | undefined => {
        const run = operationsUnder<string>(SCOPE).at(-1);
        if (run === undefined) {
            return undefined;
        }
        const runner = run.key.slice(SCOPE.length + 1);
        const name = run.tag ?? runner;
        if (run.state === `running`) {
            return { runner, name, kind: `running` };
        }
        const text =
            run.failure === undefined ? t(`chat.fleetAdvice.updateNothingNewer`, { machine: name }) : (run.failure.detail ?? run.failure.title);
        return { runner, name, kind: `ended`, text };
    });

    const hostOf = (id: string): string | undefined => runners.value.find((runner) => runner.id === id)?.host;
    // The computer that made the runner is the only one that can update it; one started by hand has none.
    const offers = (id: string): boolean => access.can(`system.manageDeviceSandbox`) && hostOf(id) !== undefined;

    // `name` is the machine's, as the strip that offers the press says it.
    const press = async ({ runner, name }: { readonly runner: string; readonly name: string }): Promise<void> => {
        const host = hostOf(runner);
        if (host === undefined) {
            return;
        }
        await startOperation<string>(keyOf(runner), {
            what: t(`sandbox.deviceRunners.updating`, { name }),
            tag: name,
            failed: (error) => noticeFrom(error, t(`chat.fleetAdvice.updateFailed`, { machine: name })),
            task: async (report) => {
                try {
                    return await updateRunner(host, runner, report.line);
                } finally {
                    refetch();
                }
            },
        });
    };
    return { last, offers, press };
};
