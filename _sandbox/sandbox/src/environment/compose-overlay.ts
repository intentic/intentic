import { parseArgs } from "node:util";
import { destination, pino } from "pino";
import { COMPOSE_OVERLAY_FORMAT, type ComposedOverlayLine } from "@intentic/sandbox-contract/schemas/compose-overlay";
import { createServices } from "../composition.js";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { loadConfig } from "../env.config.js";
import { NO_LOG_FILES } from "../logger.js";
import { composedOverlay } from "./overlay.js";
import { opt } from "../opt.js";

// THE OVERLAY THIS IMAGE WOULD COMPOSE FOR A SANDBOX, asked before a swap onto it. Run inside the TARGET image over
// read-only mounts of the running sandbox's volumes (`node /opt/sandbox/dist/environment/compose-overlay.js --base <image>`, ic's
// composition.rs), with the container's own runner-set environment replayed, it prints the overlay the target's daemon
// will compose on its first boot: its own capability fragments, its own feature packs left out where its own base bakes
// them, in the order the running daemon last wrote them (the new one finds that file too, and no record of this build). `ic`
// builds exactly that, so a swap that changes the daemon's pack steps no longer leaves one more rebuild
// pending behind it (the old daemon used to compose the overlay for the new image). One JSON line on stdout.

const { values } = parseArgs({ options: { base: { type: "string" } } });
if (values.base !== undefined && values.base.trim() !== "") {
    // What the new container is told it extends: the base its daemon composes FROM.
    process.env["SANDBOX_BASE_IMAGE"] = values.base.trim();
}

// Warnings (a fragment skipped, a policy unreadable) go to stderr, which ic keeps in its log; stdout is the answer alone.
// The volumes are mounted read-only. No log files: a file's failed open would end this process after it composed. And no
// database of the sandbox's: opening one takes this image's schema steps, so a release that added one could not answer, and
// the sandbox was built from its old recipe with one more rebuild asked for after (rog, 2026-12-24). No recipe reads either.
const logger = pino({ level: "warn" }, destination(2));
const composed = await composedOverlay(createServices(loadConfig(), logger, NO_LOG_FILES, "memory"), "written");
const line: ComposedOverlayLine = {
    compose: COMPOSE_OVERLAY_FORMAT,
    overlay: composed?.content ?? null,
    ...opt("hash", composed === undefined ? undefined : sha256Hex(composed.content)),
};
process.stdout.write(`${JSON.stringify(line)}\n`);
// Composing opened stores and timers the daemon would go on to use; the answer is all this run is for.
process.exit(0);
