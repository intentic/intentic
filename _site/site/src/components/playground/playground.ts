import { readSheet, sampleCsv } from "../../lib/playground/dashboard";
import { report } from "../../lib/playground/chart";
import { archive, organize, type Original } from "../../lib/playground/organize";
import { website } from "../../lib/playground/website";
import { chosen, dropped } from "./drop";
import { offerWriter } from "./writer";

function download(name: string, file: Blob): void {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function controls(id: string) {
    const panel = document.getElementById(id)!;
    const find = <T extends HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
    const save = find<HTMLButtonElement>("[data-save]");
    const reset = find<HTMLButtonElement>(".play-reset");
    const state = find("[data-state]");
    const summary = find("[data-summary]");
    const problem = find("[data-problem]");
    const busy = (message: string) => {
        save.disabled = true;
        state.textContent = message;
        problem.hidden = true;
    };
    const error = (text: string) => {
        busy("Check input");
        problem.textContent = text;
        problem.hidden = false;
    };
    let onSave: () => void;
    save.addEventListener("click", () => onSave());
    const ready = (details: string, action: () => void) => {
        onSave = action;
        busy("Ready to review");
        save.disabled = false;
        summary.textContent = details;
    };
    const show = (html: string, details: string) => {
        const frame = find<HTMLIFrameElement>("iframe");
        frame.inert = false;
        frame.srcdoc = html;
        ready(details, () => {
            download(id === "dashboard" ? "dashboard.html" : "index.html", new Blob([html], { type: "text/html;charset=utf-8" }));
            state.textContent = "Download requested";
        });
    };
    return { panel, find, save, reset, state, summary, busy, error, ready, show };
}

type Controls = ReturnType<typeof controls>;

function fileInput(ui: Controls, load: (files: Original[]) => Promise<() => void>, reset: () => void): void {
    const drop = ui.find(".play-drop");
    const inputs = ui.panel.querySelectorAll<HTMLInputElement>("input[type=file]");
    const preview = ui.find("iframe, .play-files");
    const selectionActive = (active: boolean) => {
        // Keep the frame laid out. Chromium can leave a new srcdoc blank when unhiding the frame.
        preview.inert = !active;
        ui.find("[data-source]").hidden = !active;
        ui.summary.hidden = !active;
        for (const select of ui.panel.querySelectorAll("select")) {
            select.disabled = !active;
        }
    };
    let revision = 0;
    const choose = async (selection: Promise<Original[]>) => {
        const current = ++revision;
        selectionActive(false);
        ui.busy("Reading files…");
        try {
            const files = await selection;
            if (!files.length) {
                throw new Error("Choose a folder that contains files.");
            }
            const commit = await load(files);
            if (current === revision) {
                selectionActive(true);
                commit();
            }
        } catch (e) {
            if (current === revision) {
                ui.error(e instanceof Error ? e.message : "Could not read the selection.");
            }
        }
    };
    ui.reset.addEventListener("click", () => {
        revision++;
        for (const input of inputs) {
            input.value = "";
        }
        selectionActive(true);
        reset();
    });
    for (const input of inputs) {
        const directory = input.hasAttribute("data-directory");
        const button = ui.find<HTMLButtonElement>(directory ? "[data-folder]" : "[data-choose]");
        if (directory) {
            button.hidden = !("webkitdirectory" in input);
            input.webkitdirectory = true;
        }
        button.addEventListener("click", () => {
            input.value = "";
            input.click();
        });
        input.addEventListener("change", () => {
            if (input.files?.length) {
                void choose(Promise.resolve(chosen(input.files)));
            }
        });
    }
    drop.addEventListener("dragover", (event) => {
        event.preventDefault();
        drop.classList.add("is-over");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
    drop.addEventListener("drop", (event) => {
        event.preventDefault();
        drop.classList.remove("is-over");
        if (event.dataTransfer) {
            void choose(dropped(event.dataTransfer));
        }
    });
    reset();
}

function dashboard(): void {
    const ui = controls("dashboard");
    const group = ui.find<HTMLSelectElement>("[data-group]");
    const measure = ui.find<HTMLSelectElement>("[data-measure]");
    const sample = readSheet(sampleCsv);
    let sheet = sample;
    const draw = () => {
        try {
            ui.show(report(sheet, Number(group.value), Number(measure.value)), "Includes group names and totals only");
        } catch (e) {
            ui.find("iframe").inert = true;
            ui.error(e instanceof Error ? e.message : "Could not build this dashboard.");
        }
    };
    const setData = (data: typeof sheet, name: string) => {
        sheet = data;
        ui.find("[data-source]").textContent = name;
        const column = (index: number) => new Option(data.headers[index], String(index));
        group.replaceChildren(...data.headers.map((_, i) => column(i)));
        measure.replaceChildren(new Option("Row count", "-1"), ...data.measures.map((i) => new Option(`Sum of ${data.headers[i]}`, String(i))));
        const dimension = data.headers.findIndex((_, i) => !data.measures.includes(i));
        group.selectedIndex = Math.max(0, dimension);
        measure.value = String(data.measures.find((i) => i !== group.selectedIndex) ?? -1);
        draw();
    };
    group.addEventListener("change", draw);
    measure.addEventListener("change", draw);
    fileInput(
        ui,
        async (files) => {
            if (files.length !== 1) {
                throw new Error("Choose one CSV file.");
            }
            const { file } = files[0]!;
            if (!/\.(csv|tsv)$/iu.test(file.name)) {
                throw new Error("Choose a CSV or TSV file.");
            }
            const data = readSheet(await file.text());
            return () => setData(data, file.name);
        },
        () => setData(sample, "Sample · Bike rentals.csv"),
    );
}

function fileOrganizer(): void {
    const ui = controls("organize");
    const kind = ui.find<HTMLSelectElement>("[data-kind]");
    const body = ui.find<HTMLTableSectionElement>("tbody");
    const sample = ["Bikes/May/rentals.csv", "Bikes/June/rentals.csv", "Bikes/route.svg", "Bikes/brief.txt", "Bikes/map.html", "Bikes/prices.json"];
    const contents = [
        sampleCsv,
        sampleCsv,
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="40"/></svg>',
        "Prepare the new route map.",
        "<h1>Harbor to Pier</h1>",
        '{"hour":23}',
    ];
    const examples = sample.map((path, i) => ({ path, file: new File([contents[i]!], path.split("/").pop()!) }));
    let originals: Original[] = [];
    let revision = 0;
    const draw = () => {
        const current = ++revision;
        const moves = organize(originals, kind.value === "extension");
        ui.find("[data-source]").textContent = `${originals === examples ? "Sample · " : ""}${moves.length} ${moves.length === 1 ? "file" : "files"}`;
        const fragment = document.createDocumentFragment();
        for (const { path, destination } of moves) {
            const row = document.createElement("tr");
            row.insertCell().textContent = path;
            row.insertCell().textContent = destination;
            fragment.append(row);
        }
        body.replaceChildren(fragment);
        const count = new Set(moves.map(({ destination }) => destination.split("/")[0])).size;
        ui.ready(`${count} ${count === 1 ? "folder" : "folders"} in the ZIP`, async () => {
            ui.busy("Preparing ZIP…");
            const isCurrent = () => current === revision && !ui.find(".play-files").inert;
            try {
                const zip = await archive(moves, (n) => {
                    if (!isCurrent()) {
                        throw new Error("Selection changed.");
                    }
                    ui.state.textContent = `Packing ${n} of ${moves.length}`;
                });
                if (!isCurrent()) {
                    return;
                }
                download("organized.zip", zip);
                ui.state.textContent = "Download requested";
                ui.save.disabled = false;
            } catch (e) {
                if (isCurrent()) {
                    ui.error(e instanceof Error ? e.message : "Could not build this ZIP.");
                }
            }
        });
    };
    kind.addEventListener("change", draw);
    fileInput(
        ui,
        async (selection) => () => {
            originals = selection;
            draw();
        },
        () => {
            originals = examples;
            kind.selectedIndex = 0;
            draw();
        },
    );
}

function pageBuilder(): void {
    const ui = controls("website");
    const template = ui.find<HTMLSelectElement>("[data-template]");
    const name = ui.find<HTMLInputElement>("[data-name]");
    const headline = ui.find<HTMLInputElement>("[data-headline]");
    const description = ui.find<HTMLTextAreaElement>("[data-description]");
    const email = ui.find<HTMLInputElement>("[data-email]");
    const draw = () => {
        ui.show(
            website({
                template: template.value,
                name: name.value,
                headline: headline.value,
                description: description.value,
                email: email.validity.valid ? email.value : "",
            }),
            "One self-contained HTML file",
        );
        if (!email.validity.valid) {
            ui.error("Enter a valid contact email or leave it blank.");
        }
    };
    ui.panel.addEventListener("input", (event) => {
        if (event.target !== ui.find("[data-prompt]")) {
            draw();
        }
    });
    ui.reset.addEventListener("click", () => {
        for (const field of ui.panel.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")) {
            field.value = field.defaultValue;
        }
        template.selectedIndex = 0;
        draw();
    });
    draw();
    void offerWriter(ui.panel);
}

export function startPlayground(): void {
    const workbench = document.getElementById("workbench")!;
    const choices = workbench.querySelectorAll<HTMLButtonElement>(".play-choices button");
    for (const choice of choices) {
        choice.addEventListener("click", () => {
            for (const button of choices) {
                const active = button === choice;
                button.setAttribute("aria-pressed", String(active));
                document.getElementById(button.getAttribute("aria-controls")!)!.hidden = !active;
            }
        });
    }
    dashboard();
    fileOrganizer();
    pageBuilder();
    workbench.hidden = false;
}
