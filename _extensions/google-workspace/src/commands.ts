import { type Args, bool, operands, parseArgs, rejectUnknownFlags } from "./cli/args.js";
import type { Command, CommandGroup, CommandHelp } from "./cli/command.js";
import { accountsHelp, authGroup, whoamiCommand } from "./services/auth.js";
import { calendarGroup } from "./services/calendar.js";
import { contactsGroup } from "./services/contacts.js";
import { docsGroup } from "./services/docs.js";
import { driveGroup } from "./services/drive.js";
import { mailGroup } from "./services/mail.js";
import { sheetsGroup } from "./services/sheets.js";

// `gw`: one command for the whole of Google Workspace. The words of a command line lead to one command, for the CLI,
// which sends the files it names (cli.ts), and for the backend, which runs it holding the card's sign-in (run.ts).

const GROUPS: readonly CommandGroup[] = [mailGroup, calendarGroup, driveGroup, docsGroup, sheetsGroup, contactsGroup, authGroup];

export type Route =
    // Help, or words that lead nowhere: said as it is, with nothing connected.
    | { readonly kind: "say"; readonly lines: readonly string[]; readonly exitCode: 0 | 2 }
    // `gw` itself does it (`accounts`, `auth login`, `auth exchange`), by the words that lead there.
    | { readonly kind: "local"; readonly name: string; readonly args: Args }
    // `args` are the command's own operands from 0: `gw mail read <id>` hands `read` just [<id>].
    | { readonly kind: "command"; readonly name: string; readonly command: Command; readonly args: Args };

const usage = (): string[] => [
    "gw: Gmail, Calendar, Drive, Docs, Sheets and Contacts for the connected Google accounts.",
    "",
    "  gw [--account <name>] [--as someone@company.com] [--json] <group> <command> [flags]",
    "",
    ...[...GROUPS, accountsHelp, whoamiCommand].map(({ name, summary }) => `  ${name.padEnd(9)} ${summary}`),
    "",
    "  gw <group>          what that group can do",
    "  --json              Google's own response instead of the summary lines",
    "  --account <name>    which connected account, when more than one is (gw accounts)",
    "  --as <email>        act as another person: company connections only",
];

const groupUsage = (group: CommandGroup): string[] => {
    const listed: readonly CommandHelp[] = [...group.commands, ...(group.local ?? [])];
    return [`${group.name}: ${group.summary}`, "", ...listed.flatMap((command) => [`  ${command.usage}`, `      ${command.summary}`])];
};

/** Where a command line leads. A flag no command reads is refused before anything runs. */
export const routeOf = (argv: readonly string[]): Route => {
    const args = parseArgs(argv);
    rejectUnknownFlags(args);
    const asked = bool(args, "help", "h");
    const [head, second] = args.positional;
    if (head === undefined || head === "help") {
        return { kind: "say", lines: usage(), exitCode: asked || head === "help" ? 0 : 2 };
    }
    if (head === accountsHelp.name) {
        return { kind: "local", name: head, args };
    }
    if (head === whoamiCommand.name) {
        return { kind: "command", name: head, command: whoamiCommand, args: operands(args, 1) };
    }
    const group = GROUPS.find((candidate) => candidate.name === head);
    if (group === undefined) {
        return { kind: "say", lines: [`No such group "${head}".`, "", ...usage()], exitCode: 2 };
    }
    // Asked for help with a command, the group's page says it: the command itself never runs.
    if (second === undefined || asked) {
        return { kind: "say", lines: groupUsage(group), exitCode: asked ? 0 : 2 };
    }
    const name = `${head} ${second}`;
    if (group.local?.some((command) => command.name === second) === true) {
        return { kind: "local", name, args: operands(args, 2) };
    }
    const command = group.commands.find((candidate) => candidate.name === second);
    if (command === undefined) {
        return { kind: "say", lines: [`"${name}" is not a command.`, "", ...groupUsage(group)], exitCode: 2 };
    }
    return { kind: "command", name, command, args: operands(args, 2) };
};
