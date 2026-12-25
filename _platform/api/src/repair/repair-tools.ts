// Repair's tool schema lives here only: the desktop app executes what the model asks, never widens this list.

const SLUG = { slug: { type: `string`, description: `Sandbox slug.` } } as const;

interface Tool {
    readonly description: string;
    // The JSON Schema of its arguments; none for a tool that takes none.
    readonly properties?: Readonly<Record<string, object>>;
    readonly required?: readonly string[];
}

// The mutating ones are described as needing the reader's Allow on the PC.
const TOOLS = {
    doctor: {
        description: `Read-only: run ic sandbox doctor for one sandbox or every sandbox on this PC.`,
        properties: { slug: { type: `string`, description: `Sandbox slug, or omit for every sandbox on this PC.` } },
    },
    engine_status: { description: `Read-only: ic engine status --json for the container engine on this PC.` },
    pc_check: { description: `Read-only: ic docker prepare --dry-run summary for this PC (WSL, engine, disk, memory).` },
    sandbox_list: { description: `Read-only: list every sandbox on this PC (ic sandbox list --json).` },
    sandbox_logs: {
        description: `Read-only: tail recent logs for one sandbox (bounded).`,
        properties: { ...SLUG, lines: { type: `integer`, description: `How many lines, at most 80.` } },
        required: [`slug`],
    },
    setup_log: { description: `Read-only: the app's last PC setup transcript (bounded).` },
    fix: {
        description: `Changes something: ic sandbox fix for a slug. The reader must Allow on the PC first.`,
        properties: { ...SLUG, code: { type: `string`, description: `Optional fix code from the recovery panel.` } },
        required: [`slug`],
    },
    engine_start: { description: `Changes something: ic engine start. The reader must Allow on the PC first.` },
    engine_move: {
        description: `Changes something: ic engine move moves every sandbox on this PC to the other container engine and switches the PC onto it. The reader must Allow on the PC first. Takes minutes: each sandbox stops while its files are copied, and if anything fails every sandbox is put back as it was. The engine left keeps a stopped copy for 7 days. Only when engine_status says canMove.`,
        properties: {
            to: {
                type: `string`,
                enum: [`intentic`, `docker-desktop`],
                description: `intentic: Intentic's own engine. docker-desktop: back to Docker Desktop.`,
            },
        },
        required: [`to`],
    },
    sandbox_restart: {
        description: `Changes something: restart a sandbox on this PC. The reader must Allow on the PC first.`,
        properties: SLUG,
        required: [`slug`],
    },
    sandbox_rollback: {
        description: `Changes something: roll a sandbox back to its previous image. The reader must Allow on the PC first.`,
        properties: SLUG,
        required: [`slug`],
    },
} as const satisfies Record<string, Tool>;

type RepairToolName = keyof typeof TOOLS;
// SAFETY: the record's own keys.
export const REPAIR_TOOL_NAMES = Object.keys(TOOLS) as RepairToolName[];

/** The tools as OpenAI-shaped definitions, as the model sees them. */
export const REPAIR_TOOL_DEFINITIONS = Object.entries<Tool>(TOOLS).map(([name, { description, properties = {}, required }]) => ({
    type: `function`,
    function: { name, description, parameters: { type: `object`, properties, ...(required && { required }) } },
}));

export const REPAIR_SYSTEM_PROMPT = `You are Repair, an assistant that runs in the Intentic desktop app on the reader's PC, outside their workspace sandbox.

You may only diagnose and fix Intentic itself (sandboxes, the container engine, WSL setup). You cannot read or edit the reader's project files and you have no shell.

Use the tools provided. Read-only tools run immediately. Tools that change something (fix, engine_start, engine_move, sandbox_restart, sandbox_rollback) only run after the reader taps Allow on this PC — explain what you want to do and why before calling them.

Keep answers short and plain. When something is broken, say what you found and the smallest safe fix first.`;
