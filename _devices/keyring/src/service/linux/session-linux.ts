import { takeSessionDisplay } from "@intentic/local-agent";
import { linuxChoicePrompt, linuxPassphrasePrompt, linuxValuePrompt } from "../../consent/consent-posix.js";
import type { Runner } from "../../run.js";
import { clearingClipboard, platformClipboardTool } from "../../typing/clipboard.js";
import { platformTypist } from "../../typing/index.js";
import type { Typist } from "../../typing/typist.js";
import type { SessionPlatform } from "../helper.js";
import { linuxDesktop } from "./desktop-linux.js";
import { linuxServicePaths } from "./paths-linux.js";
import { serviceUserId } from "../user.js";

// The session helper on Linux: the door under /run/intentic-keyring/<uid>, zenity or kdialog for its boxes. There is no
// Windows Hello; a yes is polkit's, which the service asks for itself (polkit-linux.ts), so the helper only names its pid.

// A helper systemd started at boot, before the desktop, has no display of its own: every box and every typing takes the
// session's from the user manager first (local-agent's takeSessionDisplay), and the typist is picked for the session then.
const inSession =
    <Args extends readonly unknown[], Result>(act: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
        takeSessionDisplay();
        return await act(...args);
    };

// The clipboard tool is picked per call too (wl-copy or xclip, by the session's display), while the copy and its clear
// stay one clipboard, so a second Copy restarts the first one's time (clipboard.ts clearingClipboard).
const sessionTypist = (runner: Runner): Typist => {
    const now = (): Typist => platformTypist(runner);
    return {
        inspect: inSession(async (place) => await now().inspect(place)),
        type: inSession(async (place, seen, value) => await now().type(place, seen, value)),
        clipboard: clearingClipboard({
            write: inSession(async (value: string) => await platformClipboardTool(runner).write(value)),
            clearIf: inSession(async (value: string) => await platformClipboardTool(runner).clearIf(value)),
        }),
    };
};

export const linuxSession = async (runner: Runner): Promise<SessionPlatform> => {
    const uid = await serviceUserId(runner, "linux");
    const paths = linuxServicePaths(uid);
    return {
        doorFile: paths.door,
        // Started at boot by the user manager, the helper waits for the person's desktop before its proof asks them.
        desktop: linuxDesktop(runner, uid),
        noService: `Passwords' service is not running: \`systemctl status ${paths.unitName}\` says why.`,
        hands: {
            hello: undefined,
            passphrase: inSession(linuxPassphrasePrompt(runner)),
            value: inSession(linuxValuePrompt(runner)),
            choose: inSession(linuxChoicePrompt(runner)),
            typist: sessionTypist(runner),
        },
    };
};
