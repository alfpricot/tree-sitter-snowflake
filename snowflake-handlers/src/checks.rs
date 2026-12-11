use crate::extract::Statements;
use crate::{
    AnalysisFailure, ExecutionRights, Handler, HandlerStatus, Language, RoutineKind, descendants,
    parse,
};
use std::{ops::Range, time::Duration};
use tree_sitter::{Node, Parser, Query, QueryCursor, StreamingIterator, Tree};

/// How firmly a rule's match points at a problem.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum Severity {
    /// A documented restriction matched syntactically; symbol identity is unproven.
    Warning,
    /// A proxy that requires review, not proof of a runtime violation.
    Advisory,
}

/// One restriction the analyzer checks for.
#[derive(Debug, Clone, Copy)]
#[non_exhaustive]
pub struct Rule {
    /// The stable identifier, one of the constants in [`rules`](crate::rules).
    pub id: &'static str,
    /// What was matched and why it matters.
    pub message: &'static str,
    /// How firmly the match points at a problem.
    pub severity: Severity,
}

// One `const` per rule ID, referenced both in `RULES` below and at every
// `finding_by_rule()` call site. A renamed const name is a compile
// error at every reference, and a call site can never disagree with
// its `RULES` entry, since both name the same `const`. That guarantee
// depends on every caller passing one of these consts rather than a
// fresh string literal — `finding_by_rule` still takes a plain
// `&'static str`, so a hand-typed, mistyped literal at a new call site
// would still compile and panic on ordinary input.
/// A call to `eval` in JavaScript.
pub const JS_EVAL: &str = "js-eval";
/// A library import in JavaScript.
pub const JS_IMPORT: &str = "js-import";
/// A browser or network API in JavaScript.
pub const JS_HOST_API: &str = "js-host-api";
/// Process creation in a Python procedure.
pub const PYTHON_PROCESS: &str = "python-process";
/// A construct that may run work concurrently.
pub const CONCURRENCY: &str = "concurrency";
/// Building a new Snowpark session.
pub const SESSION_BUILDER: &str = "session-builder";
/// Access to the session's JDBC connection.
pub const JDBC_CONNECTION: &str = "jdbc-connection";
/// PUT or GET run from a Python procedure.
pub const PYTHON_PUT_GET: &str = "python-put-get";
/// A stage-path pattern passed to `file.get` in Python.
pub const PYTHON_GET_PATTERN: &str = "python-get-pattern";
/// A file download to a path outside `/tmp`.
pub const LOCAL_WRITE_PATH: &str = "local-write-path";
/// A named temporary object under owner's rights.
pub const OWNER_TEMP_OBJECT: &str = "owner-temp-object";
/// A task without a warehouse calling a Scala procedure.
pub const SCALA_TASK_WAREHOUSE: &str = "scala-task-warehouse";

/// Every rule, with its identifier, message, and severity.
pub const RULES: &[Rule] = &[
    Rule {
        id: JS_EVAL,
        message: "Snowflake JavaScript does not provide eval; review this call's binding.",
        severity: Severity::Warning,
    },
    Rule {
        id: JS_IMPORT,
        message: "Snowflake JavaScript has no external library import mechanism.",
        severity: Severity::Warning,
    },
    Rule {
        id: JS_HOST_API,
        message: "This browser/network API is not provided by the Snowflake JavaScript engine.",
        severity: Severity::Advisory,
    },
    Rule {
        id: PYTHON_PROCESS,
        message: "Process creation is unsupported in Python stored procedures; review this call's binding.",
        severity: Severity::Warning,
    },
    Rule {
        id: CONCURRENCY,
        message: "Review concurrency: concurrent queries are unsupported; this construct alone does not prove concurrent queries.",
        severity: Severity::Advisory,
    },
    Rule {
        id: SESSION_BUILDER,
        message: "Creating a new Snowpark session is unsupported in Java/Scala stored procedures; review this builder use.",
        severity: Severity::Advisory,
    },
    Rule {
        id: JDBC_CONNECTION,
        message: "Access to the Snowpark session JDBC connection is unsupported in stored procedures.",
        severity: Severity::Warning,
    },
    Rule {
        id: PYTHON_PUT_GET,
        message: "Python stored procedures cannot execute PUT/GET through SQL APIs.",
        severity: Severity::Warning,
    },
    Rule {
        id: PYTHON_GET_PATTERN,
        message: "Snowpark file.get in a Python stored procedure does not support stage-path pattern matching.",
        severity: Severity::Warning,
    },
    Rule {
        id: LOCAL_WRITE_PATH,
        message: "Java/Scala procedure file downloads must write within /tmp; review this literal destination.",
        severity: Severity::Warning,
    },
    Rule {
        id: OWNER_TEMP_OBJECT,
        message: "Named temporary objects are unsupported in owner-rights Snowpark procedures, including default owner rights.",
        severity: Severity::Warning,
    },
    Rule {
        id: SCALA_TASK_WAREHOUSE,
        message: "This task calls a locally declared Scala procedure but has no warehouse; confirm name resolution and task configuration.",
        severity: Severity::Advisory,
    },
];

/// A rule that matched at a place in the SQL.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Finding {
    /// The matched rule's identifier.
    pub rule_id: &'static str,
    /// The matched rule's message.
    pub message: &'static str,
    /// The matched rule's severity.
    pub severity: Severity,
    /// Absolute half-open byte range in the original SQL source.
    pub range: Range<usize>,
}

// `name` here is a tree-sitter query capture name, not necessarily a rule
// ID — the caller falls through to its own non-rule capture handling
// (`"sql"`, `"stage-path"`, ...) when this returns `None`, so a lookup
// miss is an expected, ordinary outcome, not a programming error.
fn finding(name: &str, range: Range<usize>) -> Option<Finding> {
    RULES.iter().find(|r| r.id == name).map(|rule| Finding {
        rule_id: rule.id,
        message: rule.message,
        severity: rule.severity,
        range,
    })
}

// Builds a `Finding` for one of this module's own `RULES` entries.
// Callers are expected to pass one of the rule-ID consts above, not a
// fresh string literal: the signature still accepts any `&'static
// str`, so it cannot reject an arbitrary literal, but a call site that
// does use a const can never name a rule `RULES` doesn't have, since a
// renamed or removed const is a compile error everywhere it's
// referenced. A miss here is therefore always a real bug — the panic
// exists so it fails loudly instead of silently doing nothing the way
// an `Option`-swallowing call site could.
fn finding_by_rule(id: &'static str, range: Range<usize>) -> Finding {
    let rule = RULES
        .iter()
        .find(|r| r.id == id)
        .unwrap_or_else(|| panic!("internal error: no RULES entry for id {id:?}"));
    Finding {
        rule_id: rule.id,
        message: rule.message,
        severity: rule.severity,
        range,
    }
}

pub(crate) fn check(
    body: &Handler,
    tree: &Tree,
    query: &Query,
    sql_parser: &mut Parser,
    timeout: Option<Duration>,
) -> Result<Vec<Finding>, AnalysisFailure> {
    let source = body.source.as_ref().unwrap();
    let text = source.text();
    let mut cursor = QueryCursor::new();
    let mut matches = cursor.matches(query, tree.root_node(), text.as_bytes());
    let mut findings = Vec::new();
    while let Some(matched) = matches.next() {
        for (name, node) in query
            .capture_names()
            .iter()
            .zip(0u32..)
            .flat_map(|(&name, index)| {
                matched
                    .nodes_for_capture_index(index)
                    .map(move |node| (name, node))
            })
        {
            // The references for Snowpark rules describe procedures, not UDFs.
            if body.routine_kind == RoutineKind::Function && body.language != Language::JavaScript {
                continue;
            }
            let Some(range) = source.source_range(node.byte_range()) else {
                continue;
            };
            if let Some(diagnostic) = finding(name, range.clone()) {
                findings.push(diagnostic);
                continue;
            }
            match name {
                "sql" => {
                    if let Some(sql) = literal(node, text, body.language) {
                        let tree =
                            parse(sql_parser, &sql, timeout).ok_or(AnalysisFailure::TimedOut)?;
                        check_sql(&sql, &tree, body, range, &mut findings);
                    }
                }
                "stage-path" => {
                    if literal(node, text, body.language)
                        .is_some_and(|s| s.chars().any(|c| "*?[]".contains(c)))
                    {
                        findings.push(finding_by_rule(PYTHON_GET_PATTERN, range));
                    }
                }
                "local-path"
                    if literal(node, text, body.language).is_some_and(|s| !within_tmp(&s)) =>
                {
                    findings.push(finding_by_rule(LOCAL_WRITE_PATH, range));
                }
                _ => {}
            }
        }
    }
    if cursor.did_exceed_match_limit() {
        return Err(AnalysisFailure::MatchLimitExceeded);
    }
    findings.sort_by_key(|f| (f.range.start, f.range.end, f.rule_id));
    findings.dedup();
    Ok(findings)
}

fn check_sql(
    sql: &str,
    tree: &Tree,
    body: &Handler,
    range: Range<usize>,
    findings: &mut Vec<Finding>,
) {
    if tree.root_node().has_error() {
        return;
    }
    for node in descendants(tree.root_node()) {
        if matches!(node.kind(), "put_statement" | "get_statement") {
            if body.language == Language::Python {
                findings.push(finding_by_rule(PYTHON_PUT_GET, range.clone()));
            } else if node.kind() == "get_statement" {
                // GET's local destination is the only write path. PUT reads a
                // local source, so a non-/tmp PUT source is not a write violation.
                let local = descendants(node).find(|n| n.kind() == "literal");
                if let Some(local) = local {
                    let path = sql[local.byte_range()].trim_matches('\'');
                    if !within_tmp(path) {
                        findings.push(finding_by_rule(LOCAL_WRITE_PATH, range.clone()));
                    }
                }
            }
        }
        if body.rights == ExecutionRights::Owner && node.kind().starts_with("create_") {
            let mut cursor = node.walk();
            if node
                .named_children(&mut cursor)
                .any(|n| matches!(n.kind(), "keyword_temporary" | "keyword_volatile"))
            {
                findings.push(finding_by_rule(OWNER_TEMP_OBJECT, range.clone()));
            }
        }
    }
}

fn within_tmp(path: &str) -> bool {
    let path = path.strip_prefix("file://").unwrap_or(path);
    if !path.starts_with('/') || path.contains('\\') {
        return false;
    }
    let mut segments = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            _ => segments.push(part),
        }
    }
    segments.first() == Some(&"tmp")
}

/// Decode a conservative subset of each embedded language's literal syntax.
/// Dynamic/interpolated strings and unsupported escapes are deliberately skipped.
fn literal(node: Node<'_>, text: &str, language: Language) -> Option<String> {
    if descendants(node).any(|n| matches!(n.kind(), "interpolation" | "template_substitution")) {
        return None;
    }
    let mut raw = &text[node.byte_range()];
    let mut raw_string = false;
    if language == Language::Python {
        let prefix_end = raw.find(['\'', '"'])?;
        let prefix = raw[..prefix_end].to_ascii_lowercase();
        if !matches!(prefix.as_str(), "" | "u" | "r") {
            return None;
        }
        raw_string = prefix == "r";
        raw = &raw[prefix_end..];
    }
    let delimiter = if raw.starts_with("\"\"\"") {
        "\"\"\""
    } else if raw.starts_with("'''") {
        "'''"
    } else if raw.starts_with('"') {
        "\""
    } else if raw.starts_with('\'') {
        "'"
    } else {
        return None;
    };
    let inner = raw.strip_prefix(delimiter)?.strip_suffix(delimiter)?;
    if raw_string || (language == Language::Scala && delimiter.len() == 3) {
        return Some(inner.to_owned());
    }
    let mut result = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            result.push(c);
            continue;
        }
        let escaped = chars.next()?;
        result.push(match escaped {
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            'b' => '\u{8}',
            'f' => '\u{c}',
            '\\' => '\\',
            '\'' => '\'',
            '"' => '"',
            'u' | 'x' => {
                if escaped == 'x' && matches!(language, Language::Java | Language::Scala) {
                    return None;
                }
                let count = if escaped == 'u' { 4 } else { 2 };
                let digits: String = chars.by_ref().take(count).collect();
                // `from_str_radix` alone would accept a leading `+`.
                if digits.len() != count || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                char::from_u32(u32::from_str_radix(&digits, 16).ok()?)?
            }
            _ => return None,
        });
    }
    Some(result)
}

pub(crate) fn tasks(sql: &str, statements: &Statements<'_>, handlers: &[Handler]) -> Vec<Finding> {
    let mut result = Vec::new();
    let declarations: Vec<_> = statements
        .routines
        .iter()
        .filter(|n| n.kind() == "create_procedure")
        .filter_map(|n| n.child_by_field_name("name"))
        .map(|n| canonical_name(&sql[n.byte_range()]))
        .collect();
    for &task in statements.tasks.iter().filter(|n| !n.has_error()) {
        let Some(task_body) = task.child_by_field_name("body") else {
            continue;
        };
        let warehouse = descendants(task).any(|n| {
            n.kind() == "task_option"
                && n.end_byte() < task_body.start_byte()
                && n.child_by_field_name("warehouse").is_some()
        });
        if warehouse {
            continue;
        }
        for call in descendants(task_body).filter(|n| n.kind() == "call_statement") {
            let reference = descendants(call).find(|n| n.kind() == "object_reference");
            let Some(reference) = reference else { continue };
            let name = canonical_name(&sql[reference.byte_range()]);
            // Same-file exact qualification only. Multiple overloads are ambiguous.
            let candidates: Vec<_> = handlers
                .iter()
                .filter(|b| {
                    b.routine_kind == RoutineKind::Procedure && canonical_name(&b.name) == name
                })
                .collect();
            if candidates.len() == 1
                && candidates[0].language == Language::Scala
                // A body that exceeded a limit still declares the procedure.
                && (candidates[0].source.is_some()
                    || matches!(candidates[0].status, HandlerStatus::AnalysisFailed(_)))
                && declarations.iter().filter(|n| **n == name).count() == 1
            {
                result.push(finding_by_rule(SCALA_TASK_WAREHOUSE, call.byte_range()));
            }
        }
    }
    result
}

/// The parts of a name as Snowflake resolves them: an unquoted part folds to
/// uppercase, and a quoted part keeps its text, dots included, with `""` read
/// as one quote.
fn canonical_name(name: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut part = String::new();
    let mut quoted = false;
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.next_if_eq(&'"').is_some() => part.push('"'),
            '"' => quoted = !quoted,
            _ if quoted => part.push(c),
            '.' => parts.push(std::mem::take(&mut part)),
            _ if c.is_whitespace() => {}
            _ => part.extend(c.to_uppercase()),
        }
    }
    parts.push(part);
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_paths_that_resolve_under_tmp_are_inside_it() {
        for path in [
            "/tmp",
            "/tmp/out",
            "//tmp//out",
            "/./tmp/out",
            "/var/../tmp/out",
            "file:///tmp/out",
        ] {
            assert!(within_tmp(path), "{path}");
        }
        for path in [
            "",
            "tmp/out",
            "/",
            "/tmpx",
            "/var/tmp",
            "/tmp/../etc",
            "/tmp/..",
            "file://tmp/out",
            "/tmp\\out",
        ] {
            assert!(!within_tmp(path), "{path}");
        }
    }

    #[test]
    fn names_compare_as_snowflake_resolves_them() {
        for (left, right) in [
            ("p", r#""P""#),
            ("db.s.p", r#""DB" . "S"."P""#),
            (r#""a""b""#, r#""a""b""#),
        ] {
            assert_eq!(
                canonical_name(left),
                canonical_name(right),
                "{left} {right}"
            );
        }
        for (left, right) in [
            ("p", r#""p""#),
            ("a.b", r#""A.B""#),
            (r#""a b""#, r#""ab""#),
            (r#""a""b""#, r#""ab""#),
            ("s.p", "p"),
        ] {
            assert_ne!(
                canonical_name(left),
                canonical_name(right),
                "{left} {right}"
            );
        }
    }

    #[test]
    fn literal_escapes_need_real_hex_digits() {
        let mut parser = Parser::new();
        parser
            .set_language(&tree_sitter_python::LANGUAGE.into())
            .unwrap();
        for (source, expected) in [
            (r#""\x41""#, Some("A")),
            (r#""\u0041""#, Some("A")),
            (r#""\x+f""#, None),
            (r#""\u+041""#, None),
            (r#""\x4""#, None),
        ] {
            let tree = parser.parse(source, None).unwrap();
            let node = descendants(tree.root_node())
                .find(|n| n.kind() == "string")
                .unwrap();
            assert_eq!(
                literal(node, source, Language::Python).as_deref(),
                expected,
                "{source}"
            );
        }
    }
}
