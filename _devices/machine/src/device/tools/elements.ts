import type { Desktop, ElementAction, ElementRefs, FrameLog } from "@intentic/desktop-automation";
import { actOnElement as actOnSharedElement, assertActValue, listElements as listSharedElements } from "@intentic/desktop-automation/elements";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { calling, type Indicator, machineIndicator } from "../indicator.js";
import { assertScope } from "../policy.js";
import { assertTypable } from "./device.js";

/* A window's controls on this device: the listing and the acting are @intentic/desktop-automation's (elements.ts),
   shared with the sandbox's own desktop; this file holds them to the device's switches. Listing needs `screen`; acting
   needs `control`, and text set into a field is held to the same rule as typed text. */

// The device tool is what clicks an element by its ref here.
const WORDS = { pointerTool: "device" } as const;

export const listElements = async (
    screen: Desktop,
    input: { readonly window?: string | undefined; readonly query?: string | undefined },
    scopes: DeviceScopes,
    refs: ElementRefs,
    log: FrameLog,
): Promise<string> => {
    assertScope(scopes, "screen");
    return await listSharedElements(screen, input, refs, log, WORDS);
};

// One accessibility action on one element, shown on the device's indicator as it happens.
export const actOnElement = async (
    screen: Desktop,
    input: { readonly element: string; readonly action: ElementAction; readonly value?: string | undefined },
    scopes: DeviceScopes,
    refs: ElementRefs,
    indicator: Indicator = machineIndicator(),
): Promise<string> => {
    assertScope(scopes, "control");
    assertActValue(input);
    if (input.value !== undefined && input.action === "set_value") {
        assertTypable(input.value, scopes);
    }
    return await actOnSharedElement(screen, input, refs, async () => await indicator.control(calling.getStore()));
};
