import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

/* Is a binary on PATH? On Windows that is `<command>.exe`, the name a spawn without a shell looks for. */
export const onPath = (command: string): boolean => {
    const file = process.platform === "win32" ? `${command}.exe` : command;
    return (process.env["PATH"] ?? "").split(delimiter).some((dir) => {
        if (dir === "") {
            return false;
        }
        try {
            accessSync(join(dir, file), constants.X_OK);
            return true;
        } catch {
            return false;
        }
    });
};
