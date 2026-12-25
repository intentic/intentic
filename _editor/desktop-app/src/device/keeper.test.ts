import type { MachineEnvironment } from "../desktop";
import { keptBy, otherAgents } from "./keeper";

const windows: MachineEnvironment = { kind: `windows`, here: true, agent: true, running: true, ic: true };
const arch: MachineEnvironment = { kind: `wsl`, distro: `archlinux`, here: false, agent: true, running: true, ic: true };
const debian: MachineEnvironment = { ...arch, distro: `Debian` };
const stopped: MachineEnvironment = { ...arch, distro: `Ubuntu`, running: false };

// Every form ic has stamped on a container, older ones without the environment's own name.
it.each<[string, string | undefined, MachineEnvironment[], string | undefined]>([
    [`its own side`, undefined, [windows, arch], undefined],
    [`an empty stamp`, ``, [windows, arch], undefined],
    [`platform/env`, `linux/Debian`, [windows, arch], `WSL (Debian)`],
    [`wsl:env`, `wsl:Debian`, [windows], `WSL (Debian)`],
    [`a bare distro`, `archlinux`, [windows], `WSL (archlinux)`],
    [`linux, with one agent running`, `linux`, [windows, arch, stopped], `WSL (archlinux)`],
    [`linux, with two running`, `linux`, [windows, arch, debian], `WSL`],
    [`linux, with none`, `linux`, [windows], `WSL`],
    [`windows`, `windows`, [], `Windows`],
    [`windows/env`, `windows/windows`, [], `Windows`],
])(`names who keeps a sandbox from %s`, (_, keptElsewhere, environments, keeper) => {
    expect(keptBy({ keptElsewhere }, environments)).toBe(keeper);
});

it(`takes the side's own name where ic says it, and lists the other environments whose agent runs`, () => {
    expect(keptBy({ keptElsewhere: `linux/archlinux`, keptElsewhereName: `WSL (Arch)` }, [])).toBe(`WSL (Arch)`);
    expect(otherAgents([windows, arch, stopped])).toEqual([`WSL (archlinux)`]);
});
