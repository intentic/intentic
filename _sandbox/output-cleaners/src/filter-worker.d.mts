import type { Server } from "node:net";

export interface FilterWorker {
    server: Server;
    socketPath: string;
    listen: () => Promise<void>;
    close: () => void;
}

export const startFilterWorker: (socketPath?: string, options?: { idleMs?: number }) => FilterWorker;
