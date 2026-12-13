mod fixtures;

use std::fs;

use fixtures::TestDir;
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::scan::NodeKind;
use foldgraph::core::search::{search_tree, SearchMatch, SearchResults, MAX_SEARCH_RESULTS};

fn root_for(tree: &TestDir) -> RootDir {
    RootDir::new(tree.path()).expect("root dir")
}

fn names(results: &SearchResults) -> Vec<&str> {
    results
        .matches
        .iter()
        .map(|entry| entry.name.as_str())
        .collect()
}

fn only<'a>(results: &'a SearchResults, name: &str) -> &'a SearchMatch {
    let matches: Vec<&SearchMatch> = results
        .matches
        .iter()
        .filter(|entry| entry.name == name)
        .collect();
    assert_eq!(
        matches.len(),
        1,
        "expected one {name:?} match, got {:?}",
        names(results)
    );
    matches[0]
}

#[test]
fn finds_a_six_level_deep_name_case_insensitively() {
    let tree = TestDir::new("search-deep");
    let path = tree.file("alpha/beta/gamma/delta/epsilon/zeta/Report.txt", b"x");
    let root = root_for(&tree);

    let results = search_tree(&root, "REPORT", true, false).expect("search");
    assert!(!results.truncated);
    assert_eq!(results.skipped, 0);
    assert_eq!(results.matches.len(), 1);

    let found = &results.matches[0];
    let expected_parent = tree
        .path()
        .join("alpha/beta/gamma/delta/epsilon/zeta")
        .to_string_lossy()
        .into_owned();
    assert_eq!(found.name, "Report.txt");
    assert_eq!(found.path, path.to_string_lossy());
    assert_eq!(found.kind, NodeKind::File);
    assert!(!found.is_symlink);
    assert!(!found.is_package);
    assert!(!found.is_hidden);
    assert_eq!(found.parent_id.as_deref(), Some(expected_parent.as_str()));
}

#[test]
fn blank_query_returns_no_matches() {
    let tree = TestDir::new("search-blank");
    tree.file("needle.txt", b"x");
    let root = root_for(&tree);

    for query in ["", "   ", "\t\n"] {
        let results = search_tree(&root, query, true, true).expect("search");
        assert!(results.matches.is_empty());
        assert!(!results.truncated);
        assert_eq!(results.skipped, 0);
    }
}

#[test]
fn honours_show_files_without_hiding_folders() {
    let tree = TestDir::new("search-files");
    tree.file("match.txt", b"x");
    tree.dir("match-folder");
    let root = root_for(&tree);

    let files_off = search_tree(&root, "match", false, false).expect("search");
    assert_eq!(names(&files_off), vec!["match-folder"]);
    assert_eq!(only(&files_off, "match-folder").kind, NodeKind::Folder);

    let files_on = search_tree(&root, "match", true, false).expect("search");
    assert_eq!(names(&files_on), vec!["match-folder", "match.txt"]);
}

#[test]
fn honours_show_hidden_for_rows_and_descent() {
    let tree = TestDir::new("search-hidden");
    tree.file("visible-needle.txt", b"x");
    tree.file(".secret-needle.txt", b"x");
    tree.file(".hidden-needle/inside-needle.txt", b"x");
    let root = root_for(&tree);

    let hidden_off = search_tree(&root, "needle", true, false).expect("search");
    assert_eq!(names(&hidden_off), vec!["visible-needle.txt"]);

    let hidden_on = search_tree(&root, "needle", true, true).expect("search");
    let mut found = names(&hidden_on);
    found.sort_unstable();
    assert_eq!(
        found,
        vec![
            ".hidden-needle",
            ".secret-needle.txt",
            "inside-needle.txt",
            "visible-needle.txt"
        ]
    );
    assert!(only(&hidden_on, ".secret-needle.txt").is_hidden);
}

#[cfg(unix)]
#[test]
fn never_follows_a_symlink_or_duplicates_its_target() {
    let tree = TestDir::new("search-symlink");
    tree.file("target/needle.txt", b"x");
    tree.symlink(tree.path(), "loop");
    let root = root_for(&tree);

    let results = search_tree(&root, "needle", true, true).expect("search");
    assert_eq!(
        names(&results),
        vec!["needle.txt"],
        "the symlink loop must not be walked"
    );

    let links = search_tree(&root, "loop", true, true).expect("search");
    assert_eq!(links.matches.len(), 1);
    let link = &links.matches[0];
    assert!(link.is_symlink);
    assert_eq!(link.kind, NodeKind::Folder);
}

#[test]
fn never_descends_into_a_package() {
    let tree = TestDir::new("search-package");
    tree.file("Demo.app/needle.txt", b"x");
    let root = root_for(&tree);

    let inside = search_tree(&root, "needle", true, true).expect("search");
    assert!(inside.matches.is_empty());

    let package = search_tree(&root, "Demo", true, true).expect("search");
    assert_eq!(package.matches.len(), 1);
    let found = &package.matches[0];
    assert_eq!(found.kind, NodeKind::File);
    assert!(found.is_package);
}

#[test]
fn a_package_named_file_is_not_marked_as_a_package() {
    let tree = TestDir::new("search-package-file");
    tree.file("notes.pkg", b"x");
    let root = root_for(&tree);

    let results = search_tree(&root, "notes", true, true).expect("search");
    let found = only(&results, "notes.pkg");
    assert_eq!(found.kind, NodeKind::File);
    assert!(!found.is_package);
}

#[test]
fn stops_at_the_depth_cap() {
    let tree = TestDir::new("search-depth");
    // A file at depth 19 (19 nested folders) would be depth 20 with the file.
    let shallow: String = (1..=19)
        .map(|level| format!("level{level:02}/"))
        .collect::<String>();
    tree.file(&format!("{shallow}found-at-twenty.txt"), b"x");

    let deep: String = (1..=20)
        .map(|level| format!("level{level:02}/"))
        .collect::<String>();
    tree.file(&format!("{deep}found-at-twenty-one.txt"), b"x");

    let root = root_for(&tree);

    let results = search_tree(&root, "found-at", true, true).expect("search");
    assert_eq!(names(&results), vec!["found-at-twenty.txt"]);
}

#[test]
fn caps_the_result_set_and_reports_truncation() {
    let tree = TestDir::new("search-cap");
    for index in 0..=MAX_SEARCH_RESULTS {
        tree.file(&format!("match-{index:04}.txt"), b"x");
    }
    let root = root_for(&tree);

    let capped = search_tree(&root, "match-", true, true).expect("search");
    assert_eq!(capped.matches.len(), MAX_SEARCH_RESULTS);
    assert!(capped.truncated);

    let exactly = TestDir::new("search-cap-exact");
    for index in 0..MAX_SEARCH_RESULTS {
        exactly.file(&format!("match-{index:04}.txt"), b"x");
    }
    let exact_root = root_for(&exactly);
    let complete = search_tree(&exact_root, "match-", true, true).expect("search");
    assert_eq!(complete.matches.len(), MAX_SEARCH_RESULTS);
    assert!(!complete.truncated);
}

#[cfg(unix)]
#[test]
fn skips_an_unreadable_directory_without_failing() {
    let tree = TestDir::new("search-locked");
    tree.file("visible-needle.txt", b"x");
    tree.file("locked/inside-needle.txt", b"x");
    tree.set_mode("locked", 0o000);

    if fs::read_dir(tree.path().join("locked")).is_ok() {
        // Running as a privileged user: permission bits do not apply.
        return;
    }

    let root = root_for(&tree);
    let results = search_tree(&root, "needle", true, true).expect("search");
    assert_eq!(names(&results), vec!["visible-needle.txt"]);
    assert_eq!(results.skipped, 1);
}

#[test]
fn visits_level_order_within_a_sorted_directory() {
    let tree = TestDir::new("search-order");
    tree.dir("m1");
    tree.file("m2.txt", b"x");
    tree.dir("m3");
    tree.file("m1/m4.txt", b"x");
    tree.file("m3/m0.txt", b"x");
    let root = root_for(&tree);

    let results = search_tree(&root, "m", true, true).expect("search");
    assert_eq!(
        names(&results),
        vec!["m1", "m2.txt", "m3", "m4.txt", "m0.txt"]
    );
}

#[test]
fn an_unreadable_root_is_a_typed_error() {
    let tree = TestDir::new("search-root-gone");
    let root = root_for(&tree);
    fs::remove_dir_all(tree.path()).expect("remove root");

    let error = search_tree(&root, "needle", true, true).expect_err("removed root must fail");
    assert!(
        error.to_string().contains("cannot read"),
        "unexpected error: {error}"
    );
}
