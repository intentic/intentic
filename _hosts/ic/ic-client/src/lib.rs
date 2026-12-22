//! What `ic` says, and how a program reads it.
//!
//! `ic` prints prose for a person. A program that sets [`EVENTS_ENV`] gets one JSON object per line instead ([`Event`]),
//! each carrying the line it stands in for, so a reader never takes a sentence apart. `ic` writes them, the desktop app
//! reads them, and the TypeScript readers use the types this crate's tests write (`_shared/sandbox-run/src/generated`).

pub mod engine;
mod event;
mod plan;
mod run;
mod stop;
#[cfg(test)]
mod tests;

pub use event::{Event, Line, MoveStep, Requirement, RequirementState, UpdateStage, EVENTS_ENV};
pub use plan::{setup_plan, SetupInput, SetupPhase, SetupStep};
pub use run::{ask, ask_with_input, Ran};
pub use stop::{Stop, StopItem, StopReader};
