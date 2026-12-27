import { t } from "@intentic/ui/i18n";
import type { ToolPosture } from "../../../../models/sandbox/access/toolShelves";

const WORDS = {
    every: () => t(`sandbox.accessProfiles.everyTool`),
    noCommands: () => t(`sandbox.roleAccess.noCommands`),
    readOnly: () => t(`sandbox.roleBounds.readOnly`),
} as const satisfies Record<ToolPosture, () => string>;

/** What an access may do with its tools, as one of the three answers most owners give. */
export const postureWord = (posture: ToolPosture): string => WORDS[posture]();
