import { t } from "@intentic/ui/i18n";
import { cameraApi } from "../../../models/sandbox/camera/cameraApi";
import { type SessionStop, useSessionStops } from "../audio/sessionStop";

// A watching session's Stop, for anyone who sees the sandbox: one ledger run per session (`camera/stop/<id>`), which
// every surface offering Stop reads (audio/sessionStop.ts), and the daemon's refusal in its own words.

export const useWatchingStop = (): SessionStop => useSessionStops(`camera/stop`, (id) => cameraApi.stop(id), () => t(`sandbox.watching.stopping`));
