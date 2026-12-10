/* Shared uninstall entry for Windows and the site's one-liner: inventory facts, pure plan, one confirmation, then checklist steps.
 * Continue past failed steps and report leftovers with recovery commands; leave Docker Desktop, WSL and synced user files alone.
 * Windows uses --dry-run --ini for its choice page and plain progress lines; the retired app-specific JSON protocol is unsupported.
 * Every run that removes something leaves a record of who or what started it in the system's log (record.rs). */

mod host;
mod inventory;
mod plan;
mod record;
mod steps;

/// Docker's size words read as bytes, which the engine's disk watch reads too (engine/disk.rs).
pub use inventory::parse_docker_size;

use std::path::PathBuf;

use crate::ui;
use crate::util::{Fail, Result};
use plan::{Choice, Decision, Planned, Step};
use steps::End;

pub struct Args {
    pub keep_sandboxes: bool,
    pub delete_data: bool,
    pub confirm: Option<String>,
    pub yes: bool,
    pub dry_run: bool,
    pub ini: Option<PathBuf>,
    pub without_app: bool,
    pub nested: bool,
}

const TITLE: &str = "intentic · uninstall from this device";

pub fn run(args: Args) -> Result<()> {
    let inventory = inventory::gather();
    if args.dry_run {
        return dry_run(&inventory, &args);
    }
    let facts = &inventory.facts;
    let asked = plan::Asked {
        keep_sandboxes: args.keep_sandboxes,
        delete_data: args.delete_data,
        confirm: args.confirm.clone(),
        yes: args.yes,
        interactive: crate::tty::have_tty(),
        nested: args.nested,
    };
    let decision = plan::decide(facts, &asked);
    if let Decision::Stop(stop) = decision {
        return Err(Fail(stop));
    }
    let asks = !matches!(decision, Decision::Go(_));
    if asks || ui::is_rich() {
        show(&inventory);
    }
    let choice = match decision {
        Decision::Go(choice) => choice,
        Decision::Confirm(choice) => {
            let (question, consequence) = plan::confirm_question(facts, choice);
            if !ui::confirm(&question, &consequence, false)? {
                ui::cancelled();
                return Ok(());
            }
            choice
        }
        Decision::Typed => {
            if !typed(facts)? {
                ui::cancelled();
                return Ok(());
            }
            Choice::Everything
        }
        Decision::Pick => {
            let (question, rows) = plan::pick_question(facts);
            match ui::choose(&question, &rows, 0)? {
                Some(0) if facts.sandboxes > 0 => {
                    if !typed(facts)? {
                        ui::cancelled();
                        return Ok(());
                    }
                    Choice::Everything
                }
                Some(0) => Choice::Everything,
                Some(_) => Choice::KeepSandboxes,
                None => {
                    ui::cancelled();
                    return Ok(());
                }
            }
        }
        Decision::Stop(_) => unreachable!("stopped above"),
    };
    let arguments: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let origin = record::origin(
        std::env::var(record::FROM_VAR).ok().as_deref(),
        args.nested,
        std::env::var(record::BY_VAR).ok(),
        asks,
        &arguments,
        asked.interactive,
    );
    if choice == Choice::KeepSandboxes && facts.has_data() && !args.keep_sandboxes {
        ui::note(&format!(
            "Keeping {}: --delete-data deletes {}.",
            plan::data_phrase(facts),
            if facts.sandboxes + usize::from(facts.passwords) == 1 {
                "it"
            } else {
                "them"
            }
        ));
    }
    execute(&inventory, choice, &args, origin, asked.interactive)
}

/// The typed count that stands between choosing EVERYTHING and deleting sandboxes.
fn typed(facts: &plan::Facts) -> Result<bool> {
    let (question, consequence) = plan::typed_question(facts);
    ui::confirm_typed(&question, &consequence, &facts.sandboxes.to_string(), None)
}

/// What is here and what stays, before anything is asked or done: the report a person decides from.
fn show(inventory: &inventory::Inventory) {
    let facts = &inventory.facts;
    ui::report(TITLE, Some(&scope()));
    ui::section("found");
    ui::items(&found_items(inventory));
    let stays = plan::stays(facts);
    if !stays.is_empty() {
        ui::section("stays, not Intentic's");
        ui::items(&[ui::Item::new(ui::Tone::Skip, plan::and_list(&stays), "")]);
    }
}

fn scope() -> String {
    let device = crate::sandbox::connect::machine_label();
    format!("{device} · everything Intentic put on this device")
}

/// The report's rows: what each thing is, and how big. The person's own data is marked, since it is what a choice
/// decides about.
fn found_items(inventory: &inventory::Inventory) -> Vec<ui::Item> {
    let facts = &inventory.facts;
    let mut items = Vec::new();
    let skip = |name: &str, meta: String| ui::Item::new(ui::Tone::Skip, name, meta);
    if let Some(app) = &inventory.app {
        items.push(skip(
            "the Intentic app",
            app.version.clone().unwrap_or_default(),
        ));
    }
    if facts.sandboxes > 0 {
        let mut meta = Vec::new();
        if let Some(bytes) = facts.data_bytes.filter(|bytes| *bytes > 0) {
            meta.push(plan::size(bytes));
        }
        meta.push(inventory.sandbox_list_names());
        items.push(ui::Item::new(
            ui::Tone::Warn,
            crate::util::plural(facts.sandboxes, "sandbox"),
            meta.join(" · "),
        ));
    }
    if facts.passwords {
        items.push(ui::Item::new(
            ui::Tone::Warn,
            "your saved passwords",
            "the keyring's vault",
        ));
    }
    if facts.engine {
        let mut meta = facts
            .engine_bytes
            .filter(|bytes| *bytes > 0)
            .map(plan::size)
            .unwrap_or_default();
        if facts.engine_holds_others {
            meta = format!("{meta} · also runs containers that are not Intentic's, so it stays")
                .trim_start_matches(" · ")
                .to_string();
        }
        items.push(skip("the intentic engine", meta));
    }
    if facts.agent {
        items.push(skip(
            "the machine agent",
            if facts.folders > 0 {
                format!("syncing {}", crate::util::plural(facts.folders, "folder"))
            } else {
                String::new()
            },
        ));
    }
    if facts.windows && !facts.distros.is_empty() {
        items.push(skip("Intentic in WSL", facts.distros.join(", ")));
    }
    if facts.cache_bytes > 0 {
        items.push(skip("caches and logs", plan::size(facts.cache_bytes)));
    }
    items.push(skip("ic", String::new()));
    items
}

/// `--dry-run`: what is here and what each outcome would do, changing nothing. `--ini` is the same answer for the
/// Windows uninstaller's page.
fn dry_run(inventory: &inventory::Inventory, args: &Args) -> Result<()> {
    if let Some(path) = &args.ini {
        let text = plan::ini(&inventory.facts, &inventory.sandbox_list());
        std::fs::write(path, plan::utf16_with_bom(&text))
            .map_err(|error| Fail(format!("{} could not be written: {error}", path.display())))?;
    }
    if args.ini.is_some() {
        return Ok(());
    }
    show(inventory);
    for (title, choice) in [
        ("remove everything (ic uninstall)", Choice::Everything),
        (
            "keep my sandboxes (ic uninstall --keep-sandboxes)",
            Choice::KeepSandboxes,
        ),
    ] {
        ui::section(title);
        let rows: Vec<ui::Item> = plan::steps(&inventory.facts, choice, args.without_app)
            .into_iter()
            .map(|planned| ui::Item::new(ui::Tone::Skip, planned.label, ""))
            .collect();
        ui::items(&rows);
    }
    ui::quiet("Nothing was changed.");
    if inventory.facts.sandboxes > 0 {
        ui::later(&[(
            "delete everything, unattended".to_string(),
            format!(
                "ic uninstall --delete-data --confirm {}",
                inventory.facts.sandboxes
            ),
        )]);
    }
    Ok(())
}

/// One thing a run could not finish.
struct Left {
    label: String,
    problem: String,
    fix: String,
}

fn execute(
    inventory: &inventory::Inventory,
    choice: Choice,
    args: &Args,
    origin: record::Origin,
    terminal: bool,
) -> Result<()> {
    let facts = &inventory.facts;
    let planned = plan::steps(facts, choice, args.without_app);
    // Before anything is removed: what started this, written where the steps below cannot take it.
    let mut run_record = record::Record::here(choice, origin, terminal, &planned);
    let mut places: Vec<record::Place> = run_record.write_started().into_iter().collect();
    ui::continue_with(planned.iter().map(plan_step).collect());
    let mut left: Vec<Left> = Vec::new();
    let mut failed: Vec<Step> = Vec::new();
    for step in &planned {
        ui::step(step.step.id(), &step.label);
        let end = run_step(
            step.step,
            inventory,
            choice,
            args,
            &failed,
            &run_record.line,
        );
        run_record.step(step.step.id(), &end);
        if matches!(end, End::Left { .. }) {
            failed.push(step.step);
        }
        let (tone, note) = match end {
            End::Done(note) => (ui::Tone::Ok, note),
            End::Skipped(why) => (ui::Tone::Skip, Some(why)),
            // Said once, at the end, numbered with its fix (stop_message).
            End::Left { problem, fix } => {
                left.push(Left {
                    label: step.label.clone(),
                    problem,
                    fix,
                });
                (ui::Tone::Warn, None)
            }
        };
        if let Some(note) = &note {
            ui::note(note);
        }
        ui::settle_step(tone);
    }
    let stays = plan::stays(facts);
    let verdict = plan::verdict(facts, choice, left.len());
    places.extend(run_record.write_finished(&verdict, left.len()));
    let kept = record::where_sentence(&places);
    let instruction = if stays.is_empty() {
        kept.clone()
    } else {
        format!(
            "{} stay: they are not Intentic's. {kept}",
            plan::capitalize(&plan::and_list(&stays))
        )
    };
    if !left.is_empty() {
        return Err(Fail(format!("{}\n\n{kept}", stop_message(&verdict, &left))));
    }
    if ui::is_rich() {
        let footnotes = match choice {
            Choice::Everything => Vec::new(),
            Choice::KeepSandboxes => {
                vec![("remove the rest".to_string(), "ic uninstall".to_string())]
            }
        };
        ui::finished(&verdict, None, &instruction, &footnotes);
    } else {
        ui::done(&verdict);
        ui::quiet(&kept);
    }
    Ok(())
}

/// The stop a run that left something ends on: the verdict, then each thing left, numbered, with its own fix.
fn stop_message(verdict: &str, left: &[Left]) -> String {
    let mut message = verdict.to_string();
    for (index, one) in left.iter().enumerate() {
        message.push_str(&format!(
            "\n\n  {}. {}\n   problem: {}\n   fix:     {}",
            index + 1,
            one.label,
            one.problem,
            one.fix
        ));
    }
    message
}

/// The checklist's own step: its wire name, its words and a guess at its seconds (only ever compared).
fn plan_step(planned: &Planned) -> ui::PlanStep {
    let weight = match planned.step {
        Step::Sandboxes | Step::Engine | Step::Distros => 20,
        Step::Agent | Step::App => 10,
        _ => 2,
    };
    ui::PlanStep {
        phase: planned.step.id(),
        // One label per step of one run: a few short strings for the life of the process.
        label: Box::leak(planned.label.clone().into_boxed_str()),
        weight,
    }
}

/// One step, knowing which before it left something: whatever finishes the job later must still be here, so a failed
/// agent step keeps the agent's folder, and any failure keeps ic itself, which every fix names (`ic uninstall` again).
/// `by` is the record's line, which every machine agent uninstall is given (INTENTIC_UNINSTALL_BY).
fn run_step(
    step: Step,
    inventory: &inventory::Inventory,
    choice: Choice,
    args: &Args,
    failed: &[Step],
    by: &str,
) -> End {
    match step {
        Step::Stop => steps::stop(inventory, choice, args.without_app),
        Step::Distros => steps::distros(inventory, by),
        Step::Sandboxes => steps::sandboxes(inventory),
        Step::Agent => steps::agent(inventory, by),
        Step::Sync => steps::sync(inventory, by),
        Step::Engine => steps::engine_step(),
        Step::Files => steps::files(choice, args.without_app, failed.contains(&Step::Agent)),
        Step::App => steps::app(inventory),
        Step::Ic if !failed.is_empty() => {
            End::Skipped("Kept, so ic uninstall can finish what is listed below.".to_string())
        }
        Step::Ic => steps::ic(),
    }
}
