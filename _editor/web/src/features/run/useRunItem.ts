import type { PanelStartSource } from "@intentic/sandbox-contract/schemas/panels";
import type { Signal } from "@intentic/ui";
import { formatDateTime, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { AgentFix } from "../../models/fixes/agentFix";
import { computerRunFix, jobFix } from "../../models/runs/runFixes";
import { shareApp } from "../../models/runs/shareApp";
import type { RunActions } from "./runActions";
import type { RunItem } from "./runLanes";
import { provenanceOf, SANDBOX } from "./runRows";

/* WHAT ONE APP ON A LANE SAYS AND DOES, whichever way it is drawn: a line in three columns that opens in place
   (RunItemRow.vue), or a phone's row with one press and a sheet of the rest (RunItemPhone.vue). */

export function useRunItem(at: { readonly place: () => string; readonly item: () => RunItem }, actions: RunActions) {
    const t = useT();
    const item = computed(at.item);
    const place = computed(at.place);
    const row = computed(() => item.value.row);
    // A command that does its work on a computer from here and ends (runRows.ts), whichever lane it is on.
    const job = computed(() => row.value?.job === true);
    // Its program is the sandbox's.
    const inSandbox = computed(() => place.value === SANDBOX && !job.value);
    // The computer its presses are about.
    const device = computed(() => (job.value ? row.value?.device : undefined) ?? place.value);
    const run = computed(() => item.value.run);
    const name = computed(() => row.value?.name ?? run.value?.name ?? item.value.key);
    // A program no run.json names is stopped and read by its run id; the daemon asks for a repository and a target to close a
    // terminal of its own by, which such a program never had, so the workspace root stands in.
    const repo = computed(() => item.value.repo ?? `root`);
    const target = computed(() => row.value?.name ?? run.value?.name ?? ``);

    // Where Start found the command, each said by its own literal key so the catalogs can see every one is used.
    const foundWords = (found: PanelStartSource): string => {
        switch (found) {
            case `procfile`:
                return t(`run.view.foundProcfile`);
            case `operator`:
                return t(`run.view.foundOperator`);
            case `dev`:
                return t(`run.view.foundDev`);
            case `start`:
                return t(`run.view.foundStart`);
            case `cargo`:
                return t(`run.view.foundCargo`);
        }
    };
    const about = computed(() => {
        if (row.value === undefined) {
            return t(`run.view.notDeclared`);
        }
        if (row.value.undeclared === true) {
            return row.value.description ?? t(`run.view.notDeclared`);
        }
        return row.value.found === undefined ? row.value.description : foundWords(row.value.found);
    });

    // How it runs there, in one line: since when, who started it, which of the computer's ports the sandbox reaches for it.
    const facts = computed(() => {
        const current = run.value;
        if (inSandbox.value || current === undefined || item.value.state === `idle` || item.value.state === `starting`) {
            return undefined;
        }
        const ended = current.state === `ended` && current.endedAt !== undefined;
        const parts = [
            // What a job came to, in its own last words, before when: a narrow line keeps its start. A program's words are
            // its state's.
            ...(job.value && ended ? [current.said] : []),
            ended ? t(`run.view.endedAgo`, { ago: timeAgo(Date.parse(current.endedAt!)) }) : t(`run.view.startedAgo`, { ago: timeAgo(Date.parse(current.startedAt)) }),
            ...(current.startedBy === undefined ? [] : [t(`run.view.startedBy`, { who: current.startedBy })]),
            ...(current.ports.length === 0 || ended
                ? []
                : [t(`run.view.reaches`, { ports: current.ports.map((port) => `:${port}`).join(` `) }, current.ports.length)]),
        ];
        return parts.join(` · `);
    });
    // The line under the name: how it runs while it does, what it is otherwise.
    const line = computed(() => facts.value ?? about.value);

    // Its state, leading the line: words and a tone.
    const state = computed((): { words: string; tone: Signal } | undefined => {
        if (job.value) {
            switch (item.value.state) {
                case `running`:
                    return { words: t(`run.view.working`), tone: `info` };
                case `done`:
                    return { words: t(`run.view.done`), tone: `success` };
                case `failed`:
                    return { words: t(`run.view.failed`), tone: `danger` };
                default:
                    return undefined;
            }
        }
        if (item.value.state === `running`) {
            return { words: t(`run.view.running`), tone: `success` };
        }
        if (item.value.state === `starting`) {
            return { words: t(`run.view.starting`), tone: `info` };
        }
        if (item.value.state === `unknown`) {
            return { words: t(`run.view.mayBeRunning`), tone: `warning` };
        }
        return item.value.state === `failed` ? { words: run.value?.said ?? ``, tone: `danger` } : undefined;
    });

    // What its run on the computer was built from, and the work that landed after it: whether a Restart would bring more.
    const built = computed(() => {
        const provenance = provenanceOf(run.value);
        if (provenance === undefined || inSandbox.value || item.value.state === `idle`) {
            return undefined;
        }
        const { commit, changed, lands } = provenance;
        const from = t(`run.view.builtFrom`, { commit });
        const words = lands > 0 ? `${from} · ${t(`run.view.landsSince`, { count: lands }, lands)}` : from;
        const tip = [
            t(`run.view.builtFromTip`, { device: device.value, commit, changed, at: formatDateTime(provenance.at) }),
            ...(lands > 0 ? [t(`run.view.landsSinceTip`)] : []),
            ...(provenance.moved ? [t(`run.view.movedDuringBuild`)] : []),
        ].join(` `);
        // On the closed line only what asks for a Restart; which commit it is waits with the details.
        const behind = lands > 0 ? t(`run.view.landsBehind`, { count: lands }, lands) : from;
        return { words, tip, warns: provenance.stale ? behind : undefined };
    });

    // A program is up on the computer; a job only works, with nothing there to look at.
    const up = computed(() => !job.value && (item.value.state === `running` || item.value.state === `unknown`));
    // Run pressed again while its build still goes is a restart too: the daemon ends that terminal and starts anew.
    const again = computed(() => up.value || item.value.state === `starting`);
    // A Run or Stop on this app going, pressed here or in its preview's tab.
    const sandboxBusy = computed(() => row.value !== undefined && actions.pressing(row.value));
    const pending = computed(() => item.value.repo !== undefined && actions.pending(item.value.repo, target.value, device.value));
    const stopping = computed(() => actions.stopping(repo.value, target.value, device.value));
    // Something of it to stop on the computer: its program, or its terminal still building it.
    const stoppable = computed(() => up.value || item.value.terminal !== undefined);
    // Run again while it runs is Restart: the daemon ends the last run's terminal, and the new run stops its program.
    // A job is not run over itself: it may be halfway through the computer's disk.
    const canRun = computed(() => item.value.repo !== undefined && (job.value ? item.value.state !== `running` : row.value?.computers === true));
    const hasTerminal = computed(() => item.value.terminal !== undefined || (up.value && run.value?.state === `running` && item.value.repo !== undefined));

    const runOnComputer = (): void => {
        if (item.value.repo !== undefined) {
            actions.run(item.value.repo, target.value, device.value);
        }
    };
    const stopOnComputer = (): void => actions.stop(repo.value, target.value, device.value, run.value?.id);
    const openTerminal = (): void => {
        if (item.value.terminal !== undefined) {
            actions.reopen(item.value.terminal.session, target.value, device.value);
        } else if (run.value !== undefined && item.value.repo !== undefined) {
            actions.follow(item.value.repo, target.value, device.value, run.value.id);
        }
    };

    // The sandbox's app as it is served now: what Stop can end (its process, or the job an agent left serving it; a port
    // forwarded by hand has neither) and the address its preview and Share use.
    const live = computed(() => (inSandbox.value ? row.value?.sandbox : undefined));
    const sandboxStoppable = computed(() => live.value !== undefined && (live.value.startable || live.value.job !== undefined));


    const open = computed({
        get: () => actions.isOpen(place.value, item.value),
        set: (on: boolean) => actions.setOpen(place.value, item.value, on),
    });
    // What it runs in this place: the command run here, or the build made here for a computer.
    const command = computed(() => (inSandbox.value || job.value ? row.value?.command : row.value?.build));
    // A job at work is read in its terminal, and leaves what it printed when it ends.
    const logged = computed(() => !inSandbox.value && run.value !== undefined && !(job.value && item.value.state === `running`));
    // The whole description, when the closed line said how it runs instead.
    const fullAbout = computed(() => (facts.value === undefined ? undefined : about.value));
    // Its details while it runs here: the address its preview opens and Share hands out, and the ports it listens on.
    const address = computed(() => (item.value.state === `idle` ? undefined : live.value?.url));
    const ports = computed(() => (item.value.state === `idle` ? [] : (live.value?.servers.map((server) => server.port) ?? [])));
    const opens = computed(
        () =>
            fullAbout.value !== undefined ||
            command.value !== undefined ||
            logged.value ||
            address.value !== undefined ||
            ports.value.length > 0 ||
            (about.value?.length ?? 0) > 80,
    );

    // Share goes through the one call site every app's Share does (models/runs/shareApp.ts), whose dialog says what happened.
    const share = (from: HTMLElement | undefined): Promise<void> => shareApp({ title: name.value, url: address.value, port: ports.value[0] }, from);
    const lines = computed(() => (open.value && actions.logRun.value === run.value?.id ? actions.log.lines.value : []));

    // A run that ended in failure, with the log the row is following for it: what an agent reads first.
    const failedFix = computed((): AgentFix | undefined => {
        const ended = run.value;
        if (item.value.state !== `failed` || ended?.exitCode === undefined || item.value.repo === undefined || lines.value.length === 0) {
            return undefined;
        }
        return (job.value ? jobFix : computerRunFix)({
            repo: item.value.repo,
            target: target.value,
            device: device.value,
            exitCode: ended.exitCode,
            command: command.value,
            log: lines.value.join(`\n`),
            title: `${target.value}: ${ended.said}`,
        });
    });

    return {
        item,
        place,
        device,
        job,
        inSandbox,
        row,
        name,
        state,
        built,
        line,
        about,
        fullAbout,
        up,
        again,
        sandboxBusy,
        pending,
        stopping,
        stoppable,
        canRun,
        hasTerminal,
        sandboxStoppable,
        runOnComputer,
        stopOnComputer,
        openTerminal,
        open,
        opens,
        command,
        logged,
        address,
        ports,
        share,
        lines,
        failedFix,
    };
}

export type RunItemView = ReturnType<typeof useRunItem>;
