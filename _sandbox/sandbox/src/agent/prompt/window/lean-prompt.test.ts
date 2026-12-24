import { readdirSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { estimateTokens } from "@intentic/base/format";
import { LEAN_PROMPT } from "../system-prompt.js";

// A command the lean prompt names that the image lacks sends a small model looking for something that is not there, and
// every token past its ceiling is one such a window does not have.
test("the lean prompt fits its 600 tokens and names only commands the image ships", () => {
    const shipped = readdirSync(join(packageRoot(import.meta.url), "bin"));
    const commands = [...LEAN_PROMPT.matchAll(/`([^`]+)`/gu)].map((match) => match[1] ?? "").filter((name) => !name.startsWith("-"));

    expect(estimateTokens(LEAN_PROMPT)).toBeLessThanOrEqual(600);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.filter((name) => !shipped.includes(name))).toEqual([]);
});
