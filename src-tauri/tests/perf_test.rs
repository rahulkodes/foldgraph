mod fixtures;

use std::fs::File;
use std::path::Path;
use std::time::{Duration, Instant};

use fixtures::TestDir;
use foldgraph::core::path_safety::RootDir;
use foldgraph::core::scan::{list_children, DEFAULT_ENTRY_LIMIT};
use foldgraph::core::search::search_tree;

/// Shared macOS CI runners are slower and noisier; the timing ceilings get a
/// documented ×3 tolerance there while still catching algorithmic regressions.
fn tolerance() -> f64 {
    match std::env::var("CI") {
        Ok(value) if value == "true" || value == "1" => 3.0,
        _ => 1.0,
    }
}

fn median_ms(samples: &mut [Duration]) -> f64 {
    samples.sort();
    let middle = samples[samples.len() / 2];
    middle.as_secs_f64() * 1000.0
}

fn create_empty_file(path: &Path) {
    File::create(path).expect("create fixture file");
}

#[test]
fn lists_a_synthetic_10_000_entry_directory_within_budget() {
    let tree = TestDir::new("perf-list-10k");
    for index in 0..10_000 {
        create_empty_file(&tree.path().join(format!("entry-{index:05}.txt")));
    }
    let root = RootDir::new(tree.path()).expect("root dir");

    // Warm the directory cache and allocator before sampling.
    let warm = list_children(&root, Path::new(""), DEFAULT_ENTRY_LIMIT).expect("warmup listing");
    assert_eq!(warm.total, 10_000);
    assert_eq!(warm.nodes.len(), DEFAULT_ENTRY_LIMIT);
    assert!(warm.truncated);
    assert_eq!(warm.nodes[0].name, "entry-00000.txt");
    assert_eq!(
        warm.nodes.last().expect("last node").name,
        "entry-00499.txt"
    );

    let mut samples = Vec::new();
    for _ in 0..5 {
        let started = Instant::now();
        let listing =
            list_children(&root, Path::new(""), DEFAULT_ENTRY_LIMIT).expect("sampled listing");
        samples.push(started.elapsed());
        assert_eq!(listing.total, 10_000);
    }
    let median = median_ms(&mut samples);
    let budget = 150.0 * tolerance();
    assert!(
        median < budget,
        "listing a 10,000-entry directory took {median:.1} ms (budget {budget:.0} ms, tolerance {:.1}×); samples: {:?}",
        tolerance(),
        samples
            .iter()
            .map(|sample| format!("{:.1}ms", sample.as_secs_f64() * 1000.0))
            .collect::<Vec<_>>()
    );
}

#[test]
fn search_tree_over_a_large_multi_folder_fixture_within_budget() {
    let tree = TestDir::new("perf-search-large");
    // 100 folders × 20 files + a deep unique match = 2,001 files; broad BFS
    // walk with name sorting at every level.
    for folder in 0..100 {
        let dir = tree.dir(&format!("bucket-{folder:03}"));
        for file in 0..20 {
            create_empty_file(&dir.join(format!("item-{file:02}.dat")));
        }
    }
    let deep = "bucket-007/level-a/level-b/level-c";
    tree.dir(deep);
    create_empty_file(&tree.path().join(deep).join("needle-result.md"));
    let root = RootDir::new(tree.path()).expect("root dir");

    let warm = search_tree(&root, "needle-result", true, false).expect("warmup search");
    assert_eq!(warm.matches.len(), 1);
    assert_eq!(warm.matches[0].name, "needle-result.md");

    let mut samples = Vec::new();
    for _ in 0..5 {
        let started = Instant::now();
        let results = search_tree(&root, "needle-result", true, false).expect("sampled search");
        samples.push(started.elapsed());
        assert_eq!(results.matches.len(), 1);
    }
    let median = median_ms(&mut samples);
    let budget = 400.0 * tolerance();
    assert!(
        median < budget,
        "search_tree over a large fixture took {median:.1} ms (budget {budget:.0} ms, tolerance {:.1}×); samples: {:?}",
        tolerance(),
        samples
            .iter()
            .map(|sample| format!("{:.1}ms", sample.as_secs_f64() * 1000.0))
            .collect::<Vec<_>>()
    );
}

/// Static audit guard: heavy filesystem commands must stay on blocking workers
/// (`spawn_blocking`), never a synchronous task or a `#[tauri::command(async)]`
/// body that blocks an async runtime worker.
#[test]
fn heavy_commands_are_dispatched_to_blocking_workers() {
    let source = include_str!("../src/commands.rs");
    assert!(
        !source.contains("#[tauri::command(async)]"),
        "`#[tauri::command(async)]` sync bodies block an async worker; use async fn + spawn_blocking"
    );
    for name in [
        "list_children",
        "search_tree",
        "get_icon",
        "node_details",
        "snapshot",
        "watch_dirs",
        "next_available_name",
    ] {
        let marker = format!("pub async fn {name}(");
        let index = source
            .find(&marker)
            .unwrap_or_else(|| panic!("{name} should be an async command"));
        let tail = &source[index..];
        let end = tail
            .find("\n}\n")
            .unwrap_or_else(|| panic!("could not find end of {name}"));
        let body = &tail[..end];
        assert!(
            body.contains("spawn_blocking"),
            "{name} must offload its blocking body with tauri::async_runtime::spawn_blocking"
        );
    }
    for name in ["tree_sizes", "largest_items", "apply_plan", "undo"] {
        let marker = format!("pub async fn {name}(");
        let index = source
            .find(&marker)
            .unwrap_or_else(|| panic!("{name} should be an async command"));
        let tail = &source[index..];
        let end = tail.find("\n}\n").unwrap_or(tail.len());
        assert!(
            tail[..end].contains("spawn_blocking"),
            "{name} must keep running on a blocking worker"
        );
    }
}
