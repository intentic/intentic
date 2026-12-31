//! The workspace's repositories and their branches, for a new conversation's "Start from": `GET /git/repos`, each
//! repository's `GET /git/{repo}/branches`, and `GET /git/changes` for each one's main line and the Workspace tile's
//! count of what a save would record.

use super::endpoint::Endpoint;
use super::lenient::Millis;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// The nested repositories, workspace-relative: [`GitRepos`]. The workspace's own (`root`) is implicit.
pub const REPOS: Endpoint = Endpoint::get("/git/repos");
/// One repository's branches, `{repo}` (`root` for the workspace's own): [`GitBranches`].
pub const BRANCHES: Endpoint = Endpoint::get("/git/{repo}/branches");
/// Every repository's working changes, read here for which branch each is on, its main line and how many changes a
/// save would record: [`GitChanges`].
pub const CHANGES: Endpoint = Endpoint::get("/git/changes");

/// The workspace's own repository, in every route that names one.
pub const ROOT: &str = "root";

/// `GitReposSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct GitRepos {
    pub repos: Vec<String>,
}

/// `GitBranchesSchema`: the local branches, and the remotes' ones.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct GitBranches {
    pub branches: Vec<GitBranch>,
    pub remotes: Vec<RemoteBranch>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GitBranch {
    pub name: String,
    /// The branch the repository is on.
    pub current: bool,
    pub ahead: f64,
    pub behind: f64,
    /// When its tip was committed.
    pub at: Millis,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteBranch {
    /// `origin/feature`.
    pub name: String,
    pub remote: String,
    /// `feature`.
    pub branch: String,
    pub at: Millis,
}

/// `GitChangesSchema`, of which the app reads each repository's branch and main line, and how many changes a save
/// would record.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct GitChanges {
    pub repos: Vec<RepoChanges>,
}

impl GitChanges {
    /// The changes a Save or Commit all would record, every repository's together: the Workspace tile's count (the
    /// web's `recordableTotal`, models/workspace/changes/scratchFolders.ts).
    pub fn recordable(&self) -> u32 {
        let total: u64 = self.repos.iter().map(RepoChanges::recordable).sum();
        u32::try_from(total).unwrap_or(u32::MAX)
    }

    /// How many files each conversation landed that no commit holds yet (the web's `sessionFiles`, shipStrip.ts).
    pub fn by_agent(&self) -> BTreeMap<String, u32> {
        let mut counts = BTreeMap::new();
        for repo in &self.repos {
            let Some(origins) = &repo.origins else {
                continue;
            };
            // A file staged and edited again is two rows over one file.
            let mut seen = BTreeSet::new();
            let sides = [&repo.conflicted, &repo.staged, &repo.unstaged];
            for change in sides.into_iter().flatten() {
                if !seen.insert(path_of(change)) {
                    continue;
                }
                let from = change.get("from").and_then(serde_json::Value::as_str);
                let legs = [Some(path_of(change)), from].into_iter().flatten();
                let landed_by: BTreeSet<&String> =
                    legs.filter_map(|leg| origins.get(leg)).flatten().collect();
                for id in landed_by {
                    *counts.entry(id.clone()).or_insert(0) += 1;
                }
            }
        }
        counts
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanges {
    pub repo: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The branch its main line is (`main`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_branch: Option<String>,
    /// The files themselves, unread here.
    #[serde(default)]
    pub conflicted: Vec<serde_json::Value>,
    #[serde(default)]
    pub staged: Vec<serde_json::Value>,
    #[serde(default)]
    pub unstaged: Vec<serde_json::Value>,
    /// How many changes the daemon cut from each list above, past its budget; absent when they are complete.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<Truncated>,
    /// Untracked paths that look like scratch, which a save leaves out; absent when there are none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratch: Option<Vec<ScratchPath>>,
    /// Which conversations landed each path, newest first, a rename's old path among them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origins: Option<BTreeMap<String, Vec<String>>>,
}

impl RepoChanges {
    /// Conflicts, the index and the unstaged rows that are not scratch, plus the rows the daemon cut, less those a
    /// scratch folder accounts for (`recordableTotal` and `truncatedRecordable`).
    fn recordable(&self) -> u64 {
        let scratch = self.scratch.as_deref().unwrap_or_default();
        let unstaged = self
            .unstaged
            .iter()
            .filter(|change| !is_scratch(path_of(change), scratch))
            .count();
        let (cut_staged, cut_unstaged) = self
            .truncated
            .as_ref()
            .map_or((0, 0), |cut| (cut.staged, cut.unstaged));
        let listed = (self.conflicted.len() + self.staged.len() + unstaged) as u64;
        listed
            .saturating_add(cut_staged)
            .saturating_add(cut_unstaged - self.cut_in_folders(cut_unstaged))
    }

    /// Cut unstaged rows a scratch folder stands for: the files it holds less those listed, capped by the cut itself
    /// (`cutInFolders`, scratchFolders.ts).
    fn cut_in_folders(&self, cut_unstaged: u64) -> u64 {
        let folders = self
            .scratch
            .iter()
            .flatten()
            .filter(|entry| entry.is_folder());
        let cut: u64 = folders
            .filter_map(|folder| {
                let listed = self
                    .unstaged
                    .iter()
                    .filter(|change| path_of(change).starts_with(&folder.path))
                    .count() as u64;
                folder.files.map(|files| files.saturating_sub(listed))
            })
            .fold(0, u64::saturating_add);
        cut.min(cut_unstaged)
    }
}

/// `{ staged, unstaged }`: the rows cut from each side.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Truncated {
    pub staged: u64,
    pub unstaged: u64,
}

/// `ScratchPathSchema`: a file, or a directory (ending in `/`) standing for everything inside it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScratchPath {
    /// Relative to its repository.
    pub path: String,
    /// Why it looks like scratch (`hidden`, `byproduct`, `bulk`, …), unread here.
    pub reason: String,
    /// How many files it holds; absent for a checkout of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<u64>,
}

impl ScratchPath {
    fn is_folder(&self) -> bool {
        self.path.ends_with('/')
    }
}

/// A change's path, from the row kept whole.
fn path_of(change: &serde_json::Value) -> &str {
    change
        .get("path")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
}

/// Whether a scratch entry covers `path`: a folder everything under it, a file only itself (the contract's
/// `isScratch`).
fn is_scratch(path: &str, scratch: &[ScratchPath]) -> bool {
    scratch.iter().any(|entry| {
        if entry.is_folder() {
            path.starts_with(&entry.path)
        } else {
            path == entry.path
        }
    })
}
