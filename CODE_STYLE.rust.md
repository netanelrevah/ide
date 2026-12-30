# Code Style: Rust

## Comments
- No comments or doc comments — ever, `ponytail:` notes included. Don't restate what code does; extract instead.

## Structure
- Functions in a module that share their first argument become methods of a struct holding it:
  `ProjectFiles::new(root).read(path)`, not `read(root, path)`.

## Tests
- Unit tests sit beside their module, Go style: `files.rs` keeps its tests in `files_tests.rs`, and ends with the stub:
  ```rust
  #[cfg(test)]
  #[path = "files_tests.rs"]
  mod tests;
  ```
  The tests file starts with `use super::*;`. It is a child module, so private items stay reachable.
- Inside an inline module `#[path]` starts from `src/<file>/<module>/`: a `server` module in `host.rs` points at
  `"../../host_server_tests.rs"`.

## Dependencies (supply chain)
- Exact `=x.y.z` pins on direct dependencies; `Cargo.lock` is committed.
- **14-day cooldown:** never adopt a release (direct or transitive) younger than 14 days. Pick pinned versions by
  crates.io publish date and check the lockfile.
- Prefer the stdlib over a new crate.
