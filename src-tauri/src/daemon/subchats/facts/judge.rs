//! Judging a test run from its own output (used by [`super::scan`]): the state a
//! run reads as and the line that states its outcome.

use crate::util::text::flat_clip;

const MAX_SUMMARY: usize = 140;

/// The output line that states the outcome, when a runner printed one.
pub(super) fn outcome_line(output: &str) -> Option<String> {
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| {
            let l = l.to_ascii_lowercase();
            l.contains("test result:") || l.contains(" passed") || l.contains(" failed") || l.starts_with("tests ")
        })
        .map(|l| flat_clip(l, MAX_SUMMARY))
}

/// The run of ASCII numerals that ends `text`, as a number.
fn trailing_count(text: &str) -> Option<u64> {
    let run: String = text.chars().rev().take_while(char::is_ascii_digit).collect::<Vec<_>>().into_iter().rev().collect();
    run.parse().ok()
}

/// The first number after `needle` in `haystack`, when there is one.
fn number_after(haystack: &str, needle: &str) -> Option<u64> {
    let at = haystack.find(needle)? + needle.len();
    let run: String = haystack[at..].chars().skip_while(|c| !c.is_ascii_digit()).take_while(char::is_ascii_digit).collect();
    run.parse().ok()
}

/// Whether `lower` has `<N> <word>` with N above zero ("1 failed", "31 passed").
fn has_nonzero_count_before(lower: &str, word: &str) -> bool {
    let mut rest = lower;
    while let Some(at) = rest.find(word) {
        if trailing_count(&rest[..at]).is_some_and(|n| n > 0) {
            return true;
        }
        rest = &rest[at + word.len()..];
    }
    false
}

/// Whether `output` says something failed. Conservative on purpose: a false
/// "passed" is the bug this exists for, and a false "failed" only costs a look.
fn has_failure_marker(output: &str) -> bool {
    let lower = output.to_ascii_lowercase();
    if lower.contains("test result: failed")
        || lower.contains("could not compile")
        || lower.contains("panicked at")
        || lower.lines().any(|l| l.trim() == "failures:")
    {
        return true;
    }
    // `FAIL` / `FAILED` opening a line is vitest, jest, pytest and go.
    if output.lines().map(str::trim_start).any(|l| l.starts_with("FAIL") || l.starts_with("--- FAIL")) {
        return true;
    }
    // "N failed" with N above zero ("1 failed", "2 failed | 30 passed").
    if has_nonzero_count_before(&lower, " failed") {
        return true;
    }
    // A non-zero exit code the tool printed ("exit code 1").
    ["exit code", "exited with code", "exit status"].iter().any(|needle| {
        let mut rest = lower.as_str();
        while let Some(at) = rest.find(needle) {
            rest = &rest[at..];
            if number_after(rest, needle).is_some_and(|n| n > 0) {
                return true;
            }
            rest = &rest[needle.len()..];
        }
        false
    })
}

/// Whether `output` says the suite passed.
fn has_pass_marker(output: &str) -> bool {
    let lower = output.to_ascii_lowercase();
    lower.contains("test result: ok")
        || lower.contains("all tests passed")
        || output.lines().any(|l| l.starts_with("ok ") || l.starts_with("ok\t"))
        || has_nonzero_count_before(&lower, " passed")
}

/// Whether the tool's exit status was the test command's own: one command, or an
/// `&&` chain that ends in it. A pipe reports the last stage's status (`tail`'s),
/// and `;` or `||` report whatever ran last.
fn exit_status_is_the_suites(command: &str) -> bool {
    !command.contains(['|', ';', '\n'])
}

/// A test run's state from its own output, not from the exit status alone.
/// `failed` on the tool's error flag or any failure marker; `passed` on a pass
/// marker or a clean exit that was the suite's own; `unknown` otherwise.
pub(super) fn judge_test(command: &str, is_error: bool, output: &str) -> &'static str {
    if is_error || has_failure_marker(output) {
        "failed"
    } else if has_pass_marker(output) || exit_status_is_the_suites(command) {
        "passed"
    } else {
        "unknown"
    }
}
