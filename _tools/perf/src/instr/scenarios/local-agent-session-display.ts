import { sessionDisplayIn } from "@intentic/local-agent";
import type { Scenario } from "../scenario.js";

const ITERATIONS = 500;

export const scenario: Scenario = {
    what: "parse a 150-variable systemctl --user show-environment listing 500 times with sessionDisplayIn",
    covers: ["_devices/local-agent/src/session-display.ts#extractDisplayValue", "_devices/local-agent/src/session-display.ts#sessionDisplayIn"],
    setup: () => {
        const lines = Array.from({ length: 150 }, (_, i) => {
            switch (i) {
                case 20:
                    return "DISPLAY=:0";
                case 50:
                    return "WAYLAND_DISPLAY=wayland-0";
                case 80:
                    return "XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.ABC";
                case 110:
                    return "XDG_SESSION_TYPE=wayland";
                case 140:
                    return "XDG_CURRENT_DESKTOP=ubuntu:GNOME";
                case 141:
                    return "XAUTHORITY=$'/tmp/quoted\\nvalue'";
                default:
                    return `ENVIRONMENT_VAR_${i}=/usr/local/share/value/${i}`;
            }
        });
        const shown = `${lines.join("\n")}\n`;
        return () => {
            let last = sessionDisplayIn(shown);
            for (let i = 1; i < ITERATIONS; i += 1) {
                last = sessionDisplayIn(shown);
            }
            if (
                last.DISPLAY !== ":0" ||
                last.WAYLAND_DISPLAY !== "wayland-0" ||
                last.XAUTHORITY !== "/run/user/1000/.mutter-Xwaylandauth.ABC" ||
                last.XDG_SESSION_TYPE !== "wayland" ||
                last.XDG_CURRENT_DESKTOP !== "ubuntu:GNOME"
            ) {
                throw new Error(`unexpected sessionDisplayIn output: ${JSON.stringify(last)}`);
            }
            return { iterations: ITERATIONS, display: last };
        };
    },
};
