import { t } from "@intentic/ui/i18n";
import { type RemoteKey, SEND_KEYS, type SendKeysChord } from "./remoteKeys";

// The chords a browser cannot send, or that this computer would keep for itself outside full screen, as every menu lists
// them: what each does over there, and its keys.

export interface SendKeysItem {
    readonly id: SendKeysChord;
    readonly label: string;
    readonly keys: string;
    readonly chord: readonly RemoteKey[];
}

export const sendKeysItems = (): readonly SendKeysItem[] => [
    { id: `ctrlAltDel`, label: t(`sandbox.deviceScreen.keysCtrlAltDel`), keys: `Ctrl+Alt+Del`, chord: SEND_KEYS.ctrlAltDel },
    { id: `win`, label: t(`sandbox.deviceScreen.keysWin`), keys: `Win`, chord: SEND_KEYS.win },
    { id: `altTab`, label: t(`sandbox.deviceScreen.keysAltTab`), keys: `Alt+Tab`, chord: SEND_KEYS.altTab },
    { id: `taskManager`, label: t(`sandbox.deviceScreen.keysTaskManager`), keys: `Ctrl+Shift+Esc`, chord: SEND_KEYS.taskManager },
    { id: `printScreen`, label: t(`sandbox.deviceScreen.keysPrintScreen`), keys: `PrtSc`, chord: SEND_KEYS.printScreen },
];
