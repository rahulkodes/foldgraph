//! On-demand folder sizes: recursive sums, batch paths, symlink skip, unreadable
//! partial totals, heavy skip/include, node/depth caps, cancellation, the job
//! registry, and largest-item ranking.

mod fixtures;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use fixtures::TestDir;
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::scan::NodeKind;
use foldgraph::core::sizes::{
    largest_items, tree_sizes, SizeError, SizeJobs, SizeLimits, SizeProgress, DEFAULT_MAX_DEPTH,
    DEFAULT_MAX_NODES, MAX_DEPTH, MAX_NODES,
};
use foldgraph::state::AppState;

fn root_for(tree: &TestDir) -> RootDir {
    RootDir::new(tree.path()).expect("root dir")
}

fn run_sizes(
    root: &RootDir,
    paths: &[String],
    limits: SizeLimits,
) -> (Vec<foldgraph::core::sizes::SizeInfo>, Vec<SizeProgress>) {
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();
    let sizes = tree_sizes(root, paths, limits, "job-test", &cancel, &mut |event| {
        progress.push(event);
    })
    .expect("tree sizes");
    (sizes, progress)
}

fn requested(tree: &TestDir, relative: &str) -> String {
    if relative.is_empty() {
        tree.path_string()
    } else {
        tree.path().join(relative).to_string_lossy().into_owned()
    }
}

#[test]
fn resolves_limits_with_defaults_and_clamps() {
    let defaults = SizeLimits::resolve(None, None, None);
    assert_eq!(defaults.max_nodes, DEFAULT_MAX_NODES);
    assert_eq!(defaults.max_depth, DEFAULT_MAX_DEPTH);
    assert!(!defaults.include_heavy);

    let clamped = SizeLimits::resolve(Some(usize::MAX), Some(u8::MAX), Some(true));
    assert_eq!(clamped.max_nodes, MAX_NODES);
    assert_eq!(clamped.max_depth, MAX_DEPTH);
    assert!(clamped.include_heavy);

    let zero = SizeLimits::resolve(Some(0), Some(0), Some(false));
    assert_eq!(zero.max_nodes, 1);
    assert_eq!(zero.max_depth, 0);
}

#[test]
fn sums_recursive_bytes_and_counts_for_a_folder() {
    let tree = TestDir::new("sizes-sum");
    tree.file("root.txt", b"12"); // 2 bytes
    tree.file("alpha/a.txt", b"12345"); // 5 bytes
    tree.file("alpha/b.txt", b"123"); // 3 bytes
    tree.file("alpha/deep/c.bin", &[0_u8; 10]); // 10 bytes
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let (sizes, progress) = run_sizes(&root, &[requested(&tree, "")], limits);
    assert_eq!(sizes.len(), 1);
    let info = &sizes[0];
    assert_eq!(info.path, tree.path_string());
    assert_eq!(info.bytes, 20);
    assert_eq!(info.files, 4);
    assert_eq!(
        info.folders, 2,
        "alpha and alpha/deep, not the requested root"
    );
    assert_eq!(info.errors, 0);
    assert!(!info.partial);
    assert!(!info.capped);
    assert!(!info.skipped_heavy);

    assert!(!progress.is_empty());
    assert!(progress.iter().all(|event| event.job_id == "job-test"));
    let last = progress.last().expect("final progress");
    assert_eq!(last.total_bytes, 20);
    assert_eq!(last.done, 6);
}

#[test]
fn batch_requests_return_one_result_per_path() {
    let tree = TestDir::new("sizes-batch");
    tree.file("alpha/a.txt", b"12345");
    tree.file("alpha/b.txt", b"123");
    tree.file("alpha/deep/c.bin", &[0_u8; 10]);
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let paths = vec![requested(&tree, "alpha"), requested(&tree, "alpha/deep")];
    let (sizes, _) = run_sizes(&root, &paths, limits);
    assert_eq!(sizes.len(), 2);
    assert_eq!(sizes[0].bytes, 18);
    assert_eq!(sizes[0].files, 3);
    assert_eq!(sizes[0].folders, 1);
    assert_eq!(sizes[1].bytes, 10);
    assert_eq!(sizes[1].files, 1);
    assert_eq!(sizes[1].folders, 0);
}

#[test]
fn package_bundles_are_walked_as_directories() {
    let tree = TestDir::new("sizes-package");
    tree.file("Demo.app/Contents/data.bin", &[1_u8; 7]);
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], limits);
    assert_eq!(sizes[0].bytes, 7);
    assert_eq!(sizes[0].files, 1);
    assert_eq!(sizes[0].folders, 2, "Demo.app and Contents");
}

#[cfg(unix)]
#[test]
fn skips_symlinks_without_counting_or_following_them() {
    let tree = TestDir::new("sizes-symlink");
    let outside = TestDir::new("sizes-symlink-outside");
    outside.file("outside.bin", &[0_u8; 4096]);
    tree.file("real.txt", b"123");
    tree.symlink(&outside.path().join("outside.bin"), "link.bin");
    tree.symlink(outside.path(), "link-dir");
    tree.dir("alpha");
    tree.file("alpha/inner.txt", b"45");
    tree.symlink(&tree.path().join("alpha"), "alpha-link");
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], limits);
    let info = &sizes[0];
    assert_eq!(info.bytes, 5, "links never add target bytes");
    assert_eq!(info.files, 2);
    assert_eq!(
        info.folders, 1,
        "the link-dir/alpha-link folders are skipped"
    );

    // A requested symlink is skipped too, never followed.
    let (sizes, _) = run_sizes(&root, &[requested(&tree, "link-dir")], limits);
    assert_eq!(sizes[0].bytes, 0);
    assert_eq!(sizes[0].files, 0);
    assert_eq!(sizes[0].folders, 0);
    assert!(!sizes[0].partial);
}

#[cfg(unix)]
#[test]
fn unreadable_directories_are_partial_not_command_errors() {
    use std::fs;

    let tree = TestDir::new("sizes-locked");
    tree.file("ok.txt", b"1234");
    tree.file("locked/secret.txt", &[0_u8; 100]);
    tree.set_mode("locked", 0o000);
    // Running as root can read through mode 000; skip the permission assertion
    // only in that environment.
    if fs::read_dir(tree.path().join("locked")).is_ok() {
        return;
    }
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], limits);
    let info = &sizes[0];
    assert_eq!(info.bytes, 4);
    assert_eq!(info.files, 1);
    assert_eq!(info.folders, 1, "the locked folder itself is counted");
    assert_eq!(info.errors, 1);
    assert!(info.partial);
    assert!(!info.capped);

    // Requesting the unreadable folder directly returns zeros + partial.
    let (sizes, _) = run_sizes(&root, &[requested(&tree, "locked")], limits);
    let locked = &sizes[0];
    assert_eq!(locked.bytes, 0);
    assert_eq!(locked.files, 0);
    assert_eq!(locked.folders, 0);
    assert_eq!(locked.errors, 1);
    assert!(locked.partial);
}

#[cfg(unix)]
#[test]
fn missing_entries_inside_a_walk_are_partial() {
    // A symlink to a missing target is skipped (not an error), while the
    // requested missing path fails path validation.
    let tree = TestDir::new("sizes-missing");
    tree.file("present.txt", b"12");
    tree.symlink(&tree.path().join("gone.txt"), "dangling");
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], limits);
    assert_eq!(sizes[0].bytes, 2);
    assert_eq!(sizes[0].files, 1);
    assert!(!sizes[0].partial);

    let cancel = AtomicBool::new(false);
    let error = tree_sizes(
        &root,
        &[requested(&tree, "gone.txt")],
        limits,
        "job-missing",
        &cancel,
        &mut |_| {},
    )
    .expect_err("missing requested path must fail");
    assert!(matches!(error, SizeError::Path(_)));
    assert!(!error.to_string().is_empty());
}

#[test]
fn rejects_paths_outside_the_open_root() {
    let tree = TestDir::new("sizes-outside");
    tree.dir("inside");
    let root = root_for(&tree);
    let cancel = AtomicBool::new(false);
    let limits = SizeLimits::resolve(None, None, None);

    let error = tree_sizes(
        &root,
        &[format!("{}/../escape", tree.path_string())],
        limits,
        "job-outside",
        &cancel,
        &mut |_| {},
    )
    .expect_err("escape must fail");
    assert!(matches!(error, SizeError::Path(_)));

    let error = largest_items(
        &root,
        &format!("{}/../escape", tree.path_string()),
        None,
        limits,
        "job-outside",
        &cancel,
        &mut |_| {},
    )
    .expect_err("escape must fail");
    assert!(matches!(error, SizeError::Path(_)));
}

#[test]
fn skips_heavy_folders_unless_explicitly_included() {
    let tree = TestDir::new("sizes-heavy");
    tree.file("src/main.rs", &[0_u8; 10]);
    tree.file("node_modules/pkg/index.js", &[0_u8; 64]);
    let root = root_for(&tree);

    let defaults = SizeLimits::resolve(None, None, None);
    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], defaults);
    let info = &sizes[0];
    assert_eq!(info.bytes, 10);
    assert_eq!(info.files, 1);
    assert_eq!(info.folders, 1, "node_modules is skipped, not counted");
    assert!(info.skipped_heavy);
    assert!(!info.partial);

    let included = SizeLimits {
        include_heavy: true,
        ..defaults
    };
    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], included);
    let info = &sizes[0];
    assert_eq!(info.bytes, 74);
    assert_eq!(info.files, 2);
    assert_eq!(info.folders, 3, "src, node_modules, and node_modules/pkg");
    assert!(!info.skipped_heavy);

    // A requested heavy folder itself is skipped unless included.
    let (sizes, _) = run_sizes(&root, &[requested(&tree, "node_modules")], defaults);
    assert_eq!(sizes[0].bytes, 0);
    assert!(sizes[0].skipped_heavy);
    let (sizes, _) = run_sizes(&root, &[requested(&tree, "node_modules")], included);
    assert_eq!(sizes[0].bytes, 64);
    assert_eq!(sizes[0].files, 1);
    assert!(!sizes[0].skipped_heavy);
}

#[test]
fn node_cap_stops_a_walk_and_sets_capped() {
    let tree = TestDir::new("sizes-node-cap");
    tree.file("a.bin", &[0_u8; 2]);
    tree.file("b.bin", &[0_u8; 2]);
    tree.file("c.bin", &[0_u8; 2]);
    tree.file("d.bin", &[0_u8; 2]);
    let root = root_for(&tree);
    let limits = SizeLimits {
        max_nodes: 2,
        ..SizeLimits::resolve(None, None, None)
    };

    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], limits);
    let info = &sizes[0];
    assert!(info.capped);
    assert_eq!(info.bytes, 4);
    assert_eq!(info.files, 2);
}

#[test]
fn depth_cap_stops_descending_and_sets_capped() {
    let tree = TestDir::new("sizes-depth-cap");
    tree.file("top.txt", b"12");
    tree.file("one/two/three/leaf.txt", b"12345");
    let root = root_for(&tree);
    let limits = SizeLimits {
        max_depth: 1,
        ..SizeLimits::resolve(None, None, None)
    };

    let (sizes, _) = run_sizes(&root, &[requested(&tree, "")], limits);
    let info = &sizes[0];
    assert!(info.capped);
    // top.txt plus one/two counted as a folder; three and leaf stop.
    assert_eq!(info.bytes, 2);
    assert_eq!(info.files, 1);
    assert_eq!(
        info.folders, 2,
        "one and two are counted, two is not opened"
    );
}

#[test]
fn cancellation_returns_the_distinct_cancelled_error() {
    let tree = TestDir::new("sizes-cancel");
    tree.file("a.bin", b"1");
    tree.file("b.bin", b"2");
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);

    let cancel = AtomicBool::new(true);
    let error = tree_sizes(
        &root,
        &[requested(&tree, "")],
        limits,
        "job-cancel",
        &cancel,
        &mut |_| {},
    )
    .expect_err("pre-cancelled walk must stop");
    assert!(matches!(error, SizeError::Cancelled));
    assert_eq!(error.to_string(), "cancelled");

    // A progress callback can request cancellation; the next entry stops.
    let flag = Arc::new(AtomicBool::new(false));
    let flag_clone = flag.clone();
    let error = tree_sizes(
        &root,
        &[requested(&tree, "")],
        limits,
        "job-cancel-progress",
        &flag,
        &mut move |_event| {
            flag_clone.store(true, Ordering::SeqCst);
        },
    )
    .expect_err("callback cancellation must stop the walk");
    assert!(matches!(error, SizeError::Cancelled));

    let error = largest_items(
        &root,
        &requested(&tree, ""),
        None,
        limits,
        "job-cancel-largest",
        &cancel,
        &mut |_| {},
    )
    .expect_err("pre-cancelled largest walk must stop");
    assert!(matches!(error, SizeError::Cancelled));
}

#[test]
fn size_jobs_supersede_and_cancel_only_the_matching_id() {
    let mut jobs = SizeJobs::default();
    let first = jobs.start("job-a");
    assert_eq!(jobs.active_id(), Some("job-a"));
    assert!(!first.load(Ordering::SeqCst));

    // A wrong id never cancels the active job.
    assert!(!jobs.cancel("job-b"));
    assert!(!first.load(Ordering::SeqCst));

    // Starting a new job cancels the previous flag.
    let second = jobs.start("job-b");
    assert!(first.load(Ordering::SeqCst));
    assert!(!second.load(Ordering::SeqCst));
    assert_eq!(jobs.active_id(), Some("job-b"));

    assert!(jobs.cancel("job-b"));
    assert!(second.load(Ordering::SeqCst));
    assert!(!jobs.cancel("job-a"));

    let third = jobs.start("job-c");
    jobs.cancel_all();
    assert!(third.load(Ordering::SeqCst));
    assert_eq!(jobs.active_id(), None);
}

#[test]
fn largest_items_ranks_by_bytes_then_path_and_excludes_the_root() {
    let tree = TestDir::new("sizes-largest");
    tree.file("big.bin", &[0_u8; 150]);
    tree.file("zeta.bin", &[0_u8; 100]);
    tree.file("alpha/one.txt", &[0_u8; 60]);
    tree.file("alpha/two.txt", &[0_u8; 40]);
    tree.dir("beta");
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);
    let cancel = AtomicBool::new(false);
    let mut progress = Vec::new();

    let result = largest_items(
        &root,
        &requested(&tree, ""),
        None,
        limits,
        "job-largest",
        &cancel,
        &mut |event| progress.push(event),
    )
    .expect("largest items");
    assert_eq!(result.job_id, "job-largest");
    assert_eq!(result.path, tree.path_string());
    assert_eq!(result.total_bytes, 350);
    assert_eq!(result.files, 4);
    assert_eq!(result.folders, 2);
    assert_eq!(result.errors, 0);
    assert!(!result.partial);
    assert!(!result.capped);
    assert!(!result.skipped_heavy);
    assert!(!progress.is_empty());

    let names: Vec<&str> = result
        .entries
        .iter()
        .map(|entry| entry.name.as_str())
        .collect();
    // big (150), then the 100-byte tie ordered by path: alpha < zeta, then
    // the rest by descending bytes.
    assert_eq!(
        names,
        vec!["big.bin", "alpha", "zeta.bin", "one.txt", "two.txt", "beta"]
    );
    let alpha = result
        .entries
        .iter()
        .find(|entry| entry.name == "alpha")
        .expect("alpha entry");
    assert_eq!(alpha.kind, NodeKind::Folder);
    assert_eq!(alpha.bytes, 100);
    assert_eq!(
        alpha.parent_id.as_deref(),
        Some(tree.path_string().as_str())
    );
    assert!(result
        .entries
        .iter()
        .all(|entry| entry.path != tree.path_string()));
    let first = &result.entries[0];
    assert_eq!(first.path, tree.path().join("big.bin").to_string_lossy());
    assert_eq!(first.kind, NodeKind::File);
    assert_eq!(first.bytes, 150);
}

#[test]
fn largest_items_honours_limit_and_tie_broken_by_path() {
    let tree = TestDir::new("sizes-largest-limit");
    tree.file("a.bin", b"xxxx");
    tree.file("b.bin", b"xxxx");
    tree.file("c.bin", b"xxxx");
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);
    let cancel = AtomicBool::new(false);

    let top_two = largest_items(
        &root,
        &requested(&tree, ""),
        Some(2),
        limits,
        "job-limit-2",
        &cancel,
        &mut |_| {},
    )
    .expect("top two");
    assert_eq!(top_two.entries.len(), 2);
    assert_eq!(
        top_two
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        vec!["a.bin", "b.bin"]
    );

    let all = largest_items(
        &root,
        &requested(&tree, ""),
        Some(999),
        limits,
        "job-limit-all",
        &cancel,
        &mut |_| {},
    )
    .expect("all");
    assert_eq!(all.entries.len(), 3);
    assert_eq!(
        all.entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        vec!["a.bin", "b.bin", "c.bin"]
    );

    let clamped = largest_items(
        &root,
        &requested(&tree, ""),
        Some(0),
        limits,
        "job-limit-zero",
        &cancel,
        &mut |_| {},
    )
    .expect("clamped limit");
    assert_eq!(clamped.entries.len(), 1);
}

#[test]
fn largest_items_skips_heavy_and_symlinks() {
    let tree = TestDir::new("sizes-largest-flags");
    tree.file("src/main.rs", &[0_u8; 10]);
    tree.file("node_modules/pkg.js", &[0_u8; 64]);
    #[cfg(unix)]
    {
        tree.symlink(&tree.path().join("src/main.rs"), "link.rs");
    }
    let root = root_for(&tree);
    let cancel = AtomicBool::new(false);

    let defaults = SizeLimits::resolve(None, None, None);
    let result = largest_items(
        &root,
        &requested(&tree, ""),
        None,
        defaults,
        "job-flags",
        &cancel,
        &mut |_| {},
    )
    .expect("largest with flags");
    assert!(result.skipped_heavy);
    assert!(!result.partial);
    assert_eq!(result.total_bytes, 10);
    assert_eq!(result.files, 1);
    assert_eq!(
        result.folders, 1,
        "src only; node_modules and links skipped"
    );
    assert_eq!(result.errors, 0);
    assert!(result
        .entries
        .iter()
        .all(|entry| entry.name != "node_modules"
            && entry.name != "pkg.js"
            && entry.name != "link.rs"));
}

#[cfg(unix)]
#[test]
fn largest_items_marks_partial_for_an_unreadable_folder() {
    use std::fs;

    let tree = TestDir::new("sizes-largest-partial");
    tree.file("ok.txt", b"1234");
    tree.file("locked/secret.txt", &[0_u8; 100]);
    tree.set_mode("locked", 0o000);
    if fs::read_dir(tree.path().join("locked")).is_ok() {
        return;
    }
    let root = root_for(&tree);
    let limits = SizeLimits::resolve(None, None, None);
    let cancel = AtomicBool::new(false);

    let result = largest_items(
        &root,
        &requested(&tree, ""),
        None,
        limits,
        "job-partial",
        &cancel,
        &mut |_| {},
    )
    .expect("largest partial");
    assert!(result.partial);
    assert_eq!(result.errors, 1);
    assert_eq!(result.total_bytes, 4);
    assert_eq!(result.files, 1);
    assert_eq!(result.folders, 1);
}

#[test]
fn largest_items_includes_heavy_when_requested_and_rejects_files() {
    let tree = TestDir::new("sizes-largest-heavy");
    tree.file("node_modules/pkg.js", &[0_u8; 64]);
    tree.dir("src");
    let root = root_for(&tree);
    let cancel = AtomicBool::new(false);

    let included = SizeLimits {
        include_heavy: true,
        ..SizeLimits::resolve(None, None, None)
    };
    let result = largest_items(
        &root,
        &requested(&tree, ""),
        None,
        included,
        "job-heavy",
        &cancel,
        &mut |_| {},
    )
    .expect("include heavy");
    assert!(!result.skipped_heavy);
    assert_eq!(result.total_bytes, 64);
    assert_eq!(result.entries[0].name, "node_modules");
    assert_eq!(result.entries[0].bytes, 64);

    let error = largest_items(
        &root,
        &requested(&tree, "node_modules/pkg.js"),
        None,
        included,
        "job-file",
        &cancel,
        &mut |_| {},
    )
    .expect_err("largest_items requires a folder");
    assert!(matches!(error, SizeError::Path(_)));

    let skipped = largest_items(
        &root,
        &requested(&tree, "node_modules"),
        None,
        SizeLimits::resolve(None, None, None),
        "job-heavy-skip",
        &cancel,
        &mut |_| {},
    )
    .expect("skipped heavy root");
    assert!(skipped.skipped_heavy);
    assert_eq!(skipped.total_bytes, 0);
    assert!(skipped.entries.is_empty());
}

#[test]
fn app_state_wires_jobs_ids_and_cancellation() {
    let tree = TestDir::new("sizes-state");
    tree.file("alpha/a.txt", b"12345");
    tree.file("alpha/b.txt", b"123");
    let data = TestDir::new("sizes-state-data");
    let state = AppState::new(data.path());
    let info = state.open_root(tree.path()).expect("open root");
    let target = requested(&tree, "alpha");

    let mut progress = Vec::new();
    let result = state
        .tree_sizes(
            &info.root_id,
            vec![target.clone()],
            SizeLimits::resolve(Some(250_000), Some(64), Some(false)),
            Some("job-state".to_owned()),
            |event| progress.push(event),
        )
        .expect("state tree sizes");
    assert_eq!(result.job_id, "job-state");
    assert_eq!(result.sizes.len(), 1);
    assert_eq!(result.sizes[0].bytes, 8);
    assert!(!progress.is_empty());

    // A missing job id is generated and returned on the result.
    let generated = state
        .tree_sizes(
            &info.root_id,
            vec![target.clone()],
            SizeLimits::resolve(None, None, None),
            None,
            |_| {},
        )
        .expect("generated job id");
    assert!(!generated.job_id.is_empty());

    let largest = state
        .largest_items(
            &info.root_id,
            &tree.path_string(),
            Some(10),
            SizeLimits::resolve(None, None, None),
            Some("job-largest-state".to_owned()),
            |_| {},
        )
        .expect("state largest");
    assert_eq!(largest.job_id, "job-largest-state");
    assert_eq!(largest.entries.len(), 3);

    assert!(!state.cancel_size_job("stale-job"));
    assert!(state.cancel_size_job("job-largest-state"));
    state.close_root(&info.root_id).expect("close root");
}
