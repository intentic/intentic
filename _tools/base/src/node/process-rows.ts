/* WHO STARTED WHOM, AND THE PARENT THAT IS NOT ONE (2026-12-28). Windows keeps a process's parent id after that parent
   ends, and hands the id to another program soon after. csrss.exe and wininit.exe name an smss.exe that ends at boot, so
   a program that happens to get its old id reads as their parent, and through wininit as the parent of services.exe and
   every svchost.exe. `taskkill /T` follows the ids alone: on 2026-12-27 a stop of a benchmark on the owner's PC force-ended
   a critical svchost.exe that way, and Windows blue-screened (0xEF, CRITICAL_PROCESS_DIED, taskkill.exe the killer). A
   parent starts before its child, so a row is a child only of a process that started no later than it did. */

// (pid, parent pid, when it started in epoch ms) for every process. The start is absent where a system does not keep a
// dead parent's id (every Unix), and the ids alone are then the truth.
export type ProcessRow = readonly [pid: number, parent: number, startedAt?: number];
export type ProcessRows = readonly ProcessRow[];

/** One `pid parent [startedAt]` a line, whatever else follows (`ps` prints a state third); any other line is skipped. Pure. */
export const parseRows = (text: string): ProcessRow[] =>
    text.split(/\r?\n/).flatMap((line): ProcessRow[] => {
        const [pid, parent, startedAt] = line.trim().split(/\s+/).map(Number);
        if (pid === undefined || parent === undefined || !Number.isInteger(pid) || !Number.isInteger(parent)) {
            return [];
        }
        return [startedAt !== undefined && Number.isInteger(startedAt) ? [pid, parent, startedAt] : [pid, parent]];
    });

/**
 * Every process descended from `root`, root included. A dated row whose parent is not listed, or started after it, is
 * nobody's child: that id has been handed on. Pure.
 */
export const descendantsOf = (rows: ProcessRows, root: number): Set<number> => {
    const started = new Map(rows.map(([pid, , startedAt]) => [pid, startedAt]));
    const isChild = ([pid, parent, startedAt]: ProcessRow): boolean => {
        if (pid === parent) {
            return false;
        }
        if (startedAt === undefined) {
            return true;
        }
        const parentStarted = started.get(parent);
        return parentStarted !== undefined && parentStarted <= startedAt;
    };
    const children = rows.filter(isChild);
    const tree = new Set<number>([root]);
    let grew = true;
    while (grew) {
        grew = false;
        for (const [pid, parent] of children) {
            if (!tree.has(pid) && tree.has(parent)) {
                tree.add(pid);
                grew = true;
            }
        }
    }
    return tree;
};

// What Windows PowerShell prints parseRows' lines with. A process whose start cannot be read (Idle, System) is dated 0,
// which makes it nobody's child.
export const WINDOWS_ROWS_SCRIPT =
    'Get-CimInstance Win32_Process | ForEach-Object { $at = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }; "$($_.ProcessId) $($_.ParentProcessId) $at" }';
