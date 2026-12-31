// GitHub's pull requests, through the user's own `gh` and its login: as git.rs, each run built here, with these flags.
use serde::Deserialize;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum PullRequests {
    Review,
    Assigned,
    Mine,
    All,
}

/// A line per pull request, only what the list shows: gh's own answer names every check of each.
const PULL_REQUEST_LINE: &str = r#".[] | {
    number, title, url, draft: .isDraft, author: .author.login, base: .baseRefName, baseHash: .baseRefOid,
    head: .headRefName, headHash: .headRefOid, updated: .updatedAt, review: .reviewDecision,
    checks: (
        [.statusCheckRollup[]? | if (.conclusion // "") != "" then .conclusion else (.state // .status // "") end]
        | if any(IN("FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "CANCELLED")) then "failed"
          elif any(IN("SUCCESS", "NEUTRAL", "SKIPPED", "STALE", "COMPLETED") | not) then "running"
          elif length > 0 then "passed"
          else "" end
    )
} | tojson"#;

/// The open ones of a group, 100 at most.
pub fn build_pull_request_list_pipeline(group: PullRequests) -> Vec<Vec<String>> {
    build_list_pipeline(match group {
        PullRequests::Review => "--search=review-requested:@me",
        PullRequests::Assigned => "--search=assignee:@me",
        PullRequests::Mine => "--search=author:@me",
        PullRequests::All => "--search=",
    })
}

/// The open ones that merge `branch`.
pub fn build_branch_pull_request_list_pipeline(branch: &str) -> Vec<Vec<String>> {
    build_list_pipeline(&format!("--head={branch}"))
}

/// Opens GitHub's page for a new pull request from the checked-out branch, in the user's browser.
pub fn build_pull_request_create_pipeline() -> Vec<Vec<String>> {
    gh(["pr", "create", "--web"])
}

fn build_list_pipeline(filter: &str) -> Vec<Vec<String>> {
    gh([
        "pr",
        "list",
        "--state=open",
        "--limit=100",
        filter,
        "--json=number,title,url,isDraft,author,baseRefName,baseRefOid,headRefName,headRefOid,updatedAt,reviewDecision,statusCheckRollup",
        "--jq",
        PULL_REQUEST_LINE,
    ])
}

/// The branch the checked-out branch's pull request goes into; gh fails when it has none.
pub fn build_pull_request_base_pipeline() -> Vec<Vec<String>> {
    gh(["pr", "view", "--json=baseRefName", "--jq=.baseRefName"])
}

/// Switches to the pull request's branch, a local one that follows it.
pub fn build_pull_request_checkout_pipeline(number: u32) -> Vec<Vec<String>> {
    gh(["pr", "checkout", &number.to_string()])
}

fn gh<'a>(arguments: impl IntoIterator<Item = &'a str>) -> Vec<Vec<String>> {
    vec![["gh"].into_iter().chain(arguments).map(String::from).collect()]
}
