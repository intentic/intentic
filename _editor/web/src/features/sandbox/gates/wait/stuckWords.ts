import type { BootArea } from "@intentic/sandbox-contract/protocol/boot-areas";
import { t } from "@intentic/ui/i18n";
import type { StuckBoot } from "../../../../client/sandbox/useDaemonBoot";

// What a boot stuck on one step says, on the gate (waitReading.ts) and in the lane (shell/notifications/stuckBoot.ts): the
// step, then what the reader can do meanwhile, where that part is open.

const USABLE: readonly BootArea[] = [`files`, `terminals`, `settings`];

export const stuckLine = ({ label, open }: StuckBoot): string =>
    [t(`sandbox.wait.stuck`, { step: label }), ...(USABLE.every((area) => open.includes(area)) ? [t(`sandbox.wait.restOpen`)] : [])].join(` `);
