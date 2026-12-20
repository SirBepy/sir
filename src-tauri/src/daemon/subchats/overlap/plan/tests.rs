use super::*;
use crate::daemon::subchats::run::{SpawnSpec, StepStatus};

const ROOT: &str = "C:/work/repo";

fn writer(id: &str, after: &[&str], files: &[&str]) -> Step {
    Step {
        id: id.into(),
        title: id.into(),
        owner: Owner::Sub,
        after: after.iter().map(|s| s.to_string()).collect(),
        spawn: Some(SpawnSpec { writes: Some(true), files: Some(files.iter().map(|f| f.to_string()).collect()), ..Default::default() }),
        ..Default::default()
    }
}

fn all(steps: &[Step]) -> HashSet<String> {
    steps.iter().map(|s| s.id.clone()).collect()
}

fn pairs(steps: &[Step]) -> Vec<(String, String, Vec<String>)> {
    find_pairs(steps, &all(steps), &[ROOT.to_string()]).into_iter().map(|p| (p.a, p.b, p.files)).collect()
}

#[test]
fn two_writers_with_no_order_that_share_a_file_are_one_pair() {
    let steps = [writer("s1", &[], &["src/a.rs", "src/b.rs"]), writer("s2", &[], &["src/b.rs"])];
    assert_eq!(pairs(&steps), vec![("s1".to_string(), "s2".to_string(), vec!["src/b.rs".to_string()])]);
}

#[test]
fn an_after_path_either_way_or_through_other_steps_is_no_pair() {
    let direct = [writer("s1", &[], &["src/a.rs"]), writer("s2", &["s1"], &["src/a.rs"])];
    assert!(pairs(&direct).is_empty(), "s2 waits for s1");
    // The path may run through a step that shares nothing, and through a main step.
    let mut main = Step { id: "m".into(), title: "m".into(), after: vec!["s1".into()], ..Default::default() };
    main.owner = Owner::Main;
    let chain = [writer("s1", &[], &["src/a.rs"]), main, writer("s3", &["m"], &["src/a.rs"])];
    assert!(pairs(&chain).is_empty(), "s3 waits for s1 through the main step m");
    let apart = [writer("s1", &[], &["src/a.rs"]), writer("s2", &[], &["src/z.rs"]), writer("s3", &["s2"], &["src/a.rs"])];
    assert_eq!(pairs(&apart).len(), 1, "s3 waits only for s2, so s1 and s3 still clash");
}

#[test]
fn waiting_for_the_piece_clears_only_the_pairs_with_the_piece() {
    let steps = [writer("piece", &[], &["src/shared.rs"]), writer("a", &["piece"], &["src/shared.rs", "src/a.rs"]), writer("b", &["piece"], &["src/shared.rs", "src/b.rs"])];
    let got = pairs(&steps);
    assert_eq!(got.len(), 1, "a and b still both edit shared.rs, and nothing orders them: {got:?}");
    assert_eq!((got[0].0.as_str(), got[0].1.as_str()), ("a", "b"));
}

#[test]
fn a_shared_piece_as_its_own_step_the_others_wait_for_is_no_pair() {
    let steps = [writer("piece", &[], &["src/shared.rs"]), writer("a", &["piece"], &["src/a.rs"]), writer("b", &["piece"], &["src/b.rs"])];
    assert!(pairs(&steps).is_empty());
}

#[test]
fn a_loop_or_an_unknown_after_id_neither_hangs_nor_hides_a_pair() {
    let steps = [writer("s1", &["s2"], &["src/a.rs"]), writer("s2", &["s1"], &["src/a.rs"])];
    assert!(pairs(&steps).is_empty(), "a loop orders them both ways");
    let steps = [writer("s1", &["gone"], &["src/a.rs"]), writer("s2", &[], &["src/a.rs"])];
    assert_eq!(pairs(&steps).len(), 1);
}

#[test]
fn only_writers_with_a_file_list_are_compared() {
    let mut reader = writer("r", &[], &["src/a.rs"]);
    reader.spawn.as_mut().unwrap().writes = Some(false);
    let mut gate = writer("g", &[], &["src/a.rs"]);
    gate.spawn.as_mut().unwrap().gate = Some(true);
    let mut done = writer("d", &[], &["src/a.rs"]);
    done.status = StepStatus::Done;
    let none = writer("n", &[], &[]);
    let w = writer("w", &[], &["src/a.rs"]);
    assert!(pairs(&[reader, gate, done, none, w]).is_empty());
}

#[test]
fn folders_globs_and_absolute_paths_match_and_noise_does_not() {
    let steps = [writer("s1", &[], &["src/shared/"]), writer("s2", &[], &["C:/work/repo/src/shared/x.ts"])];
    assert_eq!(pairs(&steps).len(), 1, "a folder holds a file written with an absolute path");
    let steps = [writer("s1", &[], &["Cargo.lock", "CLAUDE.md"]), writer("s2", &[], &["Cargo.lock", "src-tauri/CLAUDE.md"])];
    assert!(pairs(&steps).is_empty(), "lockfiles and CLAUDE.md never count");
}

#[test]
fn a_pair_of_old_steps_is_not_reported_again_on_add() {
    let steps = [writer("s1", &[], &["src/a.rs"]), writer("s2", &[], &["src/a.rs"]), writer("s3", &[], &["src/a.rs"])];
    let new: HashSet<String> = ["s3".to_string()].into();
    let got: Vec<(String, String)> = find_pairs(&steps, &new, &[ROOT.to_string()]).into_iter().map(|p| (p.a, p.b)).collect();
    assert_eq!(got, vec![("s1".to_string(), "s3".to_string()), ("s2".to_string(), "s3".to_string())]);
}

#[test]
fn attach_adds_the_rows_and_a_body_with_no_pair_stays_identical() {
    let mut body = json!({"ok": true, "result": "created"});
    let before = body.clone();
    attach(&mut body, &[]);
    assert_eq!(body, before);
    attach(&mut body, &[PlanPair { a: "s1".into(), b: "s2".into(), files: vec!["src/a.rs".into()] }]);
    assert_eq!(body["ok"], json!(true), "a hit never turns ok false");
    assert_eq!(body["overlaps"], json!([{"steps": ["s1", "s2"], "files": ["src/a.rs"]}]));
    assert!(body["overlap_note"].as_str().unwrap().contains("its own step"));
}
