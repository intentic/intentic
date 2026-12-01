import { docker, dockerOk } from "../docker.js";

// The network every ADEMark container joins, with the capture sidecar on it, so each arm's traffic goes through the proxy.
export const NETWORK = "ademark-net";

export const ensureNetwork = async (): Promise<void> => {
    if (!(await dockerOk(["network", "inspect", NETWORK]))) {
        await docker(["network", "create", NETWORK]);
    }
};
