import { type Desktop, DesktopError } from "@intentic/desktop-automation";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { assertScope } from "../policy.js";
import { assertCommandAllowed } from "./shell.js";

export const openTarget = async (screen: Desktop, target: string, scopes: DeviceScopes): Promise<string> => {
    // Starting a program is what the shell switch is about, whichever verb gets it started.
    assertScope(scopes, "shell");
    if (target === "") {
        throw new DesktopError(`"target" is required: an application name, a file path, or a URL.`);
    }
    // A target with spaces that is not a URL is split into a program and arguments and spawned: a command by another door,
    // held to the switches run_command's are.
    assertCommandAllowed(target, scopes);
    await screen.launch(target);
    return `Opened ${target}. Give it a moment, then take a screenshot or list the windows to see it.`;
};
