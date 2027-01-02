import { isIPv6 } from "node:net";
import type { EngineContainer, EnginePort } from "./docker-engine.js";
import type { ComposeProject, ContainerRow } from "./stacks.js";

// WHAT THE ENGINE ANSWERS OF ITS CONTAINERS, READ AS THE DOCKER CLI PRINTS IT. A listing comes over the engine's socket or
// from the CLI (docker-engine.ts), one poll the one and the next the other, and a board must not see which: so each
// column here is written the way docker's own formatter and compose's `ls` write it.

export const LABELS = {
    project: "com.docker.compose.project",
    service: "com.docker.compose.service",
    workingDir: "com.docker.compose.project.working_dir",
    configFiles: "com.docker.compose.project.config_files",
    configHash: "com.docker.compose.config-hash",
    // Set on every container ic makes for a sandbox (_hosts/ic/src/sandbox/labels.blood).
    kind: "dev.intentic.kind",
} as const;

const joined = (ip: string, port: string): string => (isIPv6(ip) ? `[${ip}]:${port}` : `${ip}:${port}`);

const byPort = (a: EnginePort, b: EnginePort): number => {
    const [ipA, ipB] = [a.IP ?? "", b.IP ?? ""];
    return (
        a.PrivatePort - b.PrivatePort ||
        (ipA < ipB ? -1 : Number(ipA > ipB)) ||
        (a.PublicPort ?? 0) - (b.PublicPort ?? 0) ||
        (a.Type < b.Type ? -1 : Number(a.Type > b.Type))
    );
};

/** docker's `Ports` column (its formatter's DisplayablePorts): ports that follow one another on one address are one range,
 *  and one published under another number stands by itself, after the rest. */
export const displayedPorts = (ports: readonly EnginePort[]): string => {
    const shown: string[] = [];
    const mapped: string[] = [];
    const ranges = new Map<string, { readonly ip: string; readonly type: string; readonly first: number; last: number }>();
    const range = ({ ip, type, first, last }: { ip: string; type: string; first: number; last: number }): string => {
        const span = first === last ? String(first) : `${first}-${last}`;
        return `${ip === "" ? span : `${joined(ip, span)}->${span}`}/${type}`;
    };
    for (const port of ports.toSorted(byPort)) {
        const ip = port.IP ?? "";
        if (ip !== "" && port.PublicPort !== port.PrivatePort) {
            mapped.push(`${joined(ip, String(port.PublicPort ?? 0))}->${port.PrivatePort}/${port.Type}`);
            continue;
        }
        const key = `${ip}/${port.Type}`;
        const open = ranges.get(key);
        if (open !== undefined && port.PrivatePort === open.last + 1) {
            open.last = port.PrivatePort;
            continue;
        }
        if (open !== undefined) {
            shown.push(range(open));
        }
        ranges.set(key, { ip, type: port.Type, first: port.PrivatePort, last: port.PrivatePort });
    }
    return [...shown, ...[...ranges.values()].map(range), ...mapped].join(", ");
};

/** The containers as `docker ps` lists them. */
export const engineRows = (containers: readonly EngineContainer[]): ContainerRow[] =>
    containers
        .map(({ Id, Names, Image, State, Status, Labels, Ports }) => ({
            id: Id,
            // each name comes with the slash of the path it is linked under
            container: (Names ?? []).map((name) => name.slice(1)).join(","),
            ports: displayedPorts(Ports ?? []),
            image: Image === "" ? "<no image>" : Image,
            state: State,
            status: Status,
            project: Labels?.[LABELS.project] ?? "",
            service: Labels?.[LABELS.service] ?? "",
            workingDir: Labels?.[LABELS.workingDir] ?? "",
            configFiles: Labels?.[LABELS.configFiles] ?? "",
            kind: Labels?.[LABELS.kind] ?? "",
        }))
        .filter((row) => row.project !== "");

/** The projects as `docker compose ls --all` lists them: it reads the same containers, those compose hashed. */
export const engineProjects = (containers: readonly EngineContainer[], summary: (states: readonly string[]) => string): ComposeProject[] => {
    const projects = new Map<string, EngineContainer[]>();
    for (const container of containers) {
        const labels = container.Labels;
        const name = labels?.[LABELS.project] ?? "";
        if (name !== "" && labels?.[LABELS.configHash] !== undefined) {
            const own = projects.get(name);
            if (own === undefined) {
                projects.set(name, [container]);
            } else {
                own.push(container);
            }
        }
    }
    return [...projects].map(([name, own]) => {
        const files = own.map((container) => container.Labels?.[LABELS.configFiles]);
        return {
            name,
            status: summary(own.map((container) => container.State)),
            // compose's word where one of them does not say
            configFiles: files.includes(undefined)
                ? ["N/A"]
                : [...new Set(files.flatMap((each) => (each ?? "").split(",")))].filter((file) => file !== ""),
        };
    });
};
