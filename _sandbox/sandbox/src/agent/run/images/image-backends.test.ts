import { capabilitiesOf, pairHealthKey } from "@intentic/sandbox-contract/models/agent-catalog";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { RuntimeHealth } from "../../providers/adapter-health.js";
import { drawingReadyIn, imageBackendsOf } from "./image-backends.js";

// The Images role read as a preference held to what draws: its pins on a loop that draws, in order, else the first
// provider that draws on its default model, else nothing (and no tool).

const READY = () => true;
const DEFAULTS = { codex: "gpt-5.5" };

test("only the setup's pins that draw on their own loop are kept, in order, with their account and effort", () => {
    const pins: ModelPin[] = [
        { provider: "claude", model: "claude-opus-5-5" },
        { provider: "codex", model: "gpt-5.5", account: "acct-1", effort: "high" },
        { provider: "codex", model: "gpt-5.4", harness: "claude-code" },
        { provider: "codex", model: "gpt-5.4-mini", harness: "codex" },
    ];
    expect(imageBackendsOf(pins, READY, DEFAULTS)).toEqual([
        { provider: "codex", loop: "codex", model: "gpt-5.5", account: "acct-1", effort: "high" },
        { provider: "codex", loop: "codex", model: "gpt-5.4-mini" },
    ]);
});

test("a setup naming nothing that draws falls back to the first provider that draws, on its default model", () => {
    const pins: ModelPin[] = [{ provider: "claude", model: "claude-opus-5-5" }, { provider: "codex", model: "gpt-5.5", harness: "opencode" }];
    expect(imageBackendsOf(pins, READY, DEFAULTS)).toEqual([{ provider: "codex", loop: "codex", model: "gpt-5.5" }]);
    expect(imageBackendsOf([], READY, DEFAULTS)).toEqual([{ provider: "codex", loop: "codex", model: "gpt-5.5" }]);
});

test("a connection's image model draws where the setup names it, in its place in the order, and is never fallen back to", () => {
    const flux: ModelPin = { provider: "endpoint/openrouter", model: "black-forest-labs/flux.2-pro" };
    const pins: ModelPin[] = [{ provider: "claude", model: "claude-opus-5-5" }, flux, { provider: "codex", model: "gpt-5.5" }];
    expect(imageBackendsOf(pins, READY, DEFAULTS, [flux])).toEqual([flux, { provider: "codex", loop: "codex", model: "gpt-5.5" }]);
    // The same pin where its connection no longer lists it as drawing.
    expect(imageBackendsOf(pins, READY, DEFAULTS, [])).toEqual([{ provider: "codex", loop: "codex", model: "gpt-5.5" }]);
    expect(imageBackendsOf([flux], () => false, {}, [flux])).toEqual([flux]);
});

test("nothing that draws can run, or its catalog could not be read: no backend, so no tool", () => {
    const pins: ModelPin[] = [{ provider: "codex", model: "gpt-5.5" }];
    expect(imageBackendsOf(pins, () => false, DEFAULTS)).toEqual([]);
    expect(imageBackendsOf([], READY, {})).toEqual([]);
    // A pin needs no catalog: the setup named its model.
    expect(imageBackendsOf(pins, READY, {})).toEqual([{ provider: "codex", loop: "codex", model: "gpt-5.5" }]);
});

test("readiness is the health sweep's word on the drawing loop, the pair's own answer first", () => {
    const runtime = capabilitiesOf("codex", "codex").runtime;
    const at = (state: "ready" | "unknown" | "unavailable") => ({ state, checkedAt: 1 });
    const health = (entries: RuntimeHealth): RuntimeHealth => entries;
    expect(drawingReadyIn(undefined, "codex")).toBe(false);
    expect(drawingReadyIn(health({}), "codex")).toBe(false);
    expect(drawingReadyIn(health({ [runtime]: at("ready") }), "codex")).toBe(true);
    expect(drawingReadyIn(health({ [runtime]: at("unknown") }), "codex")).toBe(true);
    expect(drawingReadyIn(health({ [runtime]: at("unavailable") }), "codex")).toBe(false);
    expect(drawingReadyIn(health({ [runtime]: at("ready"), [pairHealthKey(runtime, "codex")]: at("unavailable") }), "codex")).toBe(false);
    // A provider whose models do not draw is never ready to.
    expect(drawingReadyIn(health({ [runtime]: at("ready") }), "claude")).toBe(false);
});
