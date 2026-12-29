import type { Server } from "node:net";

// What a caller sends ahead of the raw output: the finished command, and the env and cwd it ran under.
export interface FilterRequestHeader {
    command?: string;
    exitCode?: string;
    durationS?: string;
    logPath?: string;
    pipeline?: string;
    agentId?: string;
    cwd?: string;
    env?: Record<string, string | undefined>;
}

export interface FilterWorker {
    server: Server;
    socketPath: string;
    listen: () => Promise<void>;
    close: () => void;
}

export const workerSocketPath: (env?: Record<string, string | undefined>) => string;
export const handleFilterRequest: (header: FilterRequestHeader | null | undefined, raw: string) => string;
export const startFilterWorker: (socketPath?: string, options?: { idleMs?: number }) => FilterWorker;
