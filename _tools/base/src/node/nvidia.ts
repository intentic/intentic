const MIB = 1024 ** 2;

/**
 * `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`, one GPU a line: its name, a comma, its memory
 * in MiB (`[N/A]` where the driver does not say, which leaves the memory out). Pure.
 */
export const parseNvidiaSmi = (output: string): { name: string; memoryBytes?: number }[] =>
    output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .flatMap((line) => {
            const comma = line.lastIndexOf(",");
            const name = (comma < 0 ? line : line.slice(0, comma)).trim();
            const mib = comma < 0 ? Number.NaN : Number(line.slice(comma + 1).trim());
            if (
                name === "" ||
                /^(?:NVIDIA-SMI|Failed to initialize NVML|No devices were found|Unable to determine|Unknown Error|Error:)/iu.test(name)
            ) {
                return [];
            }
            return [Number.isFinite(mib) && mib > 0 ? { name, memoryBytes: mib * MIB } : { name }];
        });
