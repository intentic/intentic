import { STATE_DIR } from "@intentic/constants";
import type { GroupSamples } from "./context.ts";

// The demo's apps (src/daemon/apps): GIMP installed in the sandbox, ada-pc taking Telegram from winget, and the failed
// ShareX install Everything mode shows; a lift and a fix answer what the extension's do with no handler of their own.
export const nativeAppsSamples: GroupSamples<`nativeApps`> = () => ({
    state: undefined,
    install: { listing: `telegram`, place: `device:ada-pc`, source: `device`, build: `windows` },
    installFile: { place: `sandbox`, path: `${STATE_DIR}/records/artifacts/installers/demo/tool.deb` },
    open: { key: `debian:gimp` },
    stop: { key: `debian:gimp` },
    remove: { key: `debian:gimp` },
    cancel: { id: `job-sharex`, source: `intentic.windows-apps` },
    lift: { source: `debian`, place: `sandbox`, lift: { kind: `capability`, what: `gpu` } },
    fix: { job: { id: `job-sharex`, source: `intentic.windows-apps` } },
});
