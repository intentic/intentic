import { parseElementTreeJson } from "@intentic/desktop-automation";
import type { Scenario } from "../scenario.js";

export const scenario: Scenario = {
    what: "read the Windows helper's full 2,500-control UI Automation tree",
    covers: ["_devices/desktop-automation/src/parse.ts#parseElementTreeJson"],
    setup: () => {
        const elements = Array.from({ length: 2_500 }, (_, index) => ({
            id: `42.${index}`,
            type: "ControlType.Button",
            name: `Open ${index}`,
            enabled: true,
            depth: 3,
            x: index % 20,
            y: Math.floor(index / 20),
            width: 32,
            height: 24,
            invoke: true,
            focusable: true,
        }));
        const json = JSON.stringify({ window: { id: "42", app: "Files", title: "Photos" }, elements, truncated: true });
        return () => {
            const tree = parseElementTreeJson(json);
            if (
                !tree.truncated ||
                tree.window.id !== "42" ||
                tree.elements.length !== elements.length ||
                tree.elements.some(
                    (row, i) =>
                        row.id !== elements[i]!.id ||
                        row.name !== elements[i]!.name ||
                        row.role !== "button" ||
                        row.bounds.y !== elements[i]!.y ||
                        row.actions.join(",") !== "invoke,focus",
                )
            ) {
                throw new Error("lost or misread a UI Automation row");
            }
            return tree;
        };
    },
};
