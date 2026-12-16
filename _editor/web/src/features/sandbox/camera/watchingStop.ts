import { t } from "@intentic/ui/i18n";
import { useCameraApi } from "../../../models/sandbox/camera/cameraApi";
import { type SessionStop, useSessionStops } from "../audio/sessionStop";

// A watching session's Stop, for anyone who sees the sandbox: one ledger run per session (`camera/stop/<id>`), which
// every surface offering Stop reads (audio/sessionStop.ts), and the daemon's refusal in its own words.

export const useWatchingStop = (): SessionStop => {
    const api = useCameraApi();
    return useSessionStops(`camera/stop`, (id) => api.stop(id), () => t(`sandbox.watching.stopping`));
};
