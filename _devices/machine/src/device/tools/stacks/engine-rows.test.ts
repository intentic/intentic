import type { EngineContainer, EnginePort } from "./docker-engine.js";
import { displayedPorts, engineProjects, engineRows, LABELS } from "./engine-rows.js";

// The engine's JSON read as the docker CLI prints it. What each case expects is what Docker 29 and Compose 5 printed for
// such containers, so a listing says the same whichever of the two answered it.

const port = (PrivatePort: number, PublicPort?: number, IP?: string, Type = "tcp"): EnginePort => ({
    PrivatePort,
    Type,
    ...(PublicPort === undefined ? {} : { PublicPort }),
    ...(IP === undefined ? {} : { IP }),
});

test.each<[string, readonly EnginePort[], string]>([
    ["nothing", [], ""],
    ["a port only exposed, with no address or an empty one", [port(3128, undefined, "")], "3128/tcp"],
    ["one published under another number, on both families", [port(5432, 5440, "::"), port(5432, 5440, "0.0.0.0")], "0.0.0.0:5440->5432/tcp, [::]:5440->5432/tcp"],
    ["one published under its own number", [port(80, 80, "127.0.0.1")], "127.0.0.1:80->80/tcp"],
    ["ports that follow one another", [port(8002, 8002, "0.0.0.0"), port(8000, 8000, "0.0.0.0"), port(8001, 8001, "0.0.0.0")], "0.0.0.0:8000-8002->8000-8002/tcp"],
    ["a gap, which starts a range of its own", [port(1), port(2), port(4)], "1-2/tcp, 4/tcp"],
    ["protocols, each apart", [port(53, undefined, undefined, "udp"), port(53), port(54)], "53-54/tcp, 53/udp"],
    ["other numbers last", [port(80, 8080, "0.0.0.0"), port(443), port(90, 90, "0.0.0.0")], "0.0.0.0:90->90/tcp, 443/tcp, 0.0.0.0:8080->80/tcp"],
])("the ports column says %s as docker prints it", (_what, ports, printed) => {
    expect(displayedPorts(ports)).toBe(printed);
});

const container = (Id: string, labels: Partial<Record<keyof typeof LABELS, string>>, over: Partial<EngineContainer> = {}): EngineContainer => ({
    Id,
    Names: [`/${Id}-1`],
    Image: "web:1",
    State: "running",
    Status: "Up 3 hours (healthy)",
    Labels: Object.fromEntries(Object.entries(labels).map(([name, value]) => [LABELS[name as keyof typeof LABELS], value])),
    Ports: [],
    ...over,
});

test("a container reads as its docker ps row, and one of no project is not listed", () => {
    const shop = { project: "shop", service: "web", workingDir: "/srv/shop", configFiles: "/srv/a.yaml,/srv/b.yaml", kind: "sandbox" };
    const rows = engineRows([
        container("a1", shop, { Names: ["/shop-web-1", "/other/alias"], Ports: [port(80)] }),
        container("b2", { project: "shop" }, { Image: "", Names: null, Ports: null }),
        container("c3", {}),
        container("d4", {}, { Labels: null }),
    ]);
    expect(rows).toEqual([
        { id: "a1", container: "shop-web-1,other/alias", ports: "80/tcp", image: "web:1", state: "running", status: "Up 3 hours (healthy)", ...shop },
        { id: "b2", container: "", ports: "", image: "<no image>", state: "running", status: "Up 3 hours (healthy)", project: "shop", service: "", workingDir: "", configFiles: "", kind: "" },
    ]);
});

test("a project is the containers compose hashed, with every file any of them names, or compose's N/A where one names none", () => {
    const hashed = (project: string, configFiles?: string) => ({ project, configHash: "h", ...(configFiles === undefined ? {} : { configFiles }) });
    const projects = engineProjects(
        [
            container("a", hashed("shop", "/a.yaml,/b.yaml")),
            container("b", hashed("shop", "/b.yaml,/c.yaml"), { State: "exited" }),
            container("c", { project: "shop", configFiles: "/not-hashed.yaml" }),
            container("d", hashed("old", "/o.yaml")),
            container("e", hashed("old")),
            container("f", { project: "never-hashed" }),
        ],
        (states) => states.join("+"),
    );
    expect(projects).toEqual([
        { name: "shop", status: "running+exited", configFiles: ["/a.yaml", "/b.yaml", "/c.yaml"] },
        { name: "old", status: "running+running", configFiles: ["N/A"] },
    ]);
});
