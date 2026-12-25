import { serveWorkerCall } from "@intentic/ui/worker-call";
import { moduleRun } from "./moduleRun";

/* One worker an app: ending it ends the module, whatever that was doing. */
serveWorkerCall(moduleRun());
