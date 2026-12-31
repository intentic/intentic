import { t } from "@intentic/ui/i18n";
import { ref } from "vue";
import { stuckBoot } from "../../client/sandbox/useDaemonBoot";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { pageArea } from "../../features/sandbox/gates/pageArea";
import { useSandboxGateState } from "../../features/sandbox/gates/workspaceShown";
import type { RouteRead } from "../../lib/routes/links";
import { hold } from "../../workbench/notifications/notifications";

// A SANDBOX THAT ANSWERS WHILE PART OF IT NEVER OPENS: one step of its boot ran out of its time and has not ended. No
// outage, since the page reads and saves files beside it, so the outage's card never spoke of it and what waited looked
// merely slow. Over a page on screen; the gate in front of any other says the same (gates/wait/waitReading.ts).
export const holdStuckBoot = (route: () => RouteRead): void => {
    const { active, connection } = useSandbox();
    const { gated } = useSandboxGateState(() => pageArea(route()));
    // By the step, so another one stuck after it is said.
    const dismissed = ref<string>();
    hold(`sandbox-stuck-boot`, () => {
        const stuck = connection.value.phase === `online` && !gated.value ? stuckBoot.value : undefined;
        if (stuck === undefined || stuck.step === dismissed.value) {
            return undefined;
        }
        return {
            kind: `condition`,
            tone: `warning`,
            title: t(`sandbox.wait.stuckTitle`, { name: active.value?.name ?? `` }),
            // Not what works meanwhile, as the gate says it: the reader is on a page that does.
            detail: `${t(`sandbox.wait.stuck`, { step: stuck.label })} ${t(`sandbox.wait.stuckRestart`)}`,
            dismiss: () => (dismissed.value = stuck.step),
        };
    });
};
