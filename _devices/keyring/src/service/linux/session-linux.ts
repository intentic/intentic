import { takeSessionDisplay } from "@intentic/local-agent";
import { linuxChoicePrompt, linuxPassphrasePrompt, linuxValuePrompt } from "../../consent/consent-posix.js";
import type { Runner } from "../../run.js";
import { platformTypist } from "../../typing/index.js";
import type { Typist } from "../../typing/typist.js";
import type { SessionPlatform } from "../helper.js";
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

const sessionTypist = (runner: Runner): Typist => {
    const now = (): Typist => platformTypist(runner);
    return {
        inspect: inSession(async (place) => await now().inspect(place)),
        type: inSession(async (place, seen, value) => await now().type(place, seen, value)),
        clipboard: {
            write: inSession(async (value: string) => (await Promise.resolve(now().clipboard?.write(value))) ?? { ok: false, reason: "This session has no clipboard." }),
            clearIf: inSession(async (value: string) => await now().clipboard?.clearIf(value)),
        },
    };
};

export const linuxSession = async (runner: Runner): Promise<SessionPlatform> => {
    const paths = linuxServicePaths(await serviceUserId(runner, "linux"));
    return {
        doorFile: paths.door,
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
