//! The workspace's repositories and their branches, for a new conversation's "Start from": `GET /git/repos`, each
//! repository's `GET /git/{repo}/branches`, and `GET /git/changes` for each one's main line.

use super::endpoint::Endpoint;
use super::lenient::Millis;
use serde::{Deserialize, Serialize};

/// The nested repositories, workspace-relative: [`GitRepos`]. The workspace's own (`root`) is implicit.
pub const REPOS: Endpoint = Endpoint::get("/git/repos");
/// One repository's branches, `{repo}` (`root` for the workspace's own): [`GitBranches`].
pub const BRANCHES: Endpoint = Endpoint::get("/git/{repo}/branches");
/// Every repository's working changes, read here for which branch each is on and its main line: [`GitChanges`].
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

/// `GitChangesSchema`, of which the app reads each repository's branch and main line.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct GitChanges {
    pub repos: Vec<RepoChanges>,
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
}
