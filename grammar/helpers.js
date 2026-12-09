export function make_keyword(word) {
  let str = '';
  for (var i = 0; i < word.length; i++) {
    str = str + '[' + word.charAt(i).toLowerCase() + word.charAt(i).toUpperCase() + ']';
  }
  return new RegExp(str);
}

// Merges rule modules into one rules object, refusing a key two modules
// both define: a plain object spread lets the later module win silently,
// which once hid one module's rule behind another's of the same name.
export function merge_rules(...modules) {
  const merged = {};
  for (const module of modules) {
    for (const [name, rule] of Object.entries(module)) {
      if (Object.hasOwn(merged, name)) {
        throw new Error(`grammar rule "${name}" is defined by more than one module`);
      }
      merged[name] = rule;
    }
  }
  return merged;
}

export function optional_parenthesis(node) {
  return prec.right(choice(node, wrapped_in_parenthesis(node)));
}

export function wrapped_in_parenthesis(node) {
  if (node) {
    return seq('(', node, ')');
  }
  return seq('(', ')');
}

export function comma_list(field, requireFirst) {
  let sequence = seq(field, repeat(seq(',', field)));

  if (requireFirst) {
    return sequence;
  }

  return optional(sequence);
}

export function paren_list(field, requireFirst) {
  return wrapped_in_parenthesis(comma_list(field, requireFirst));
}

// CREATE [OR REPLACE] [modifiers] kind [IF NOT EXISTS] name — the header
// most CREATE statements open with. Returns the sequence members, so a
// caller spreads them into its own `seq`. `kind` is one rule or a list of
// them. Statements that take no IF NOT EXISTS spell their header out.
// `or_alter` also takes CREATE OR ALTER, which Snowflake accepts only for
// some object types: set it for those alone.
export function create_header(
  $,
  kind,
  { modifiers = [], name = $.object_reference, or_alter = false } = {},
) {
  return [
    $.keyword_create,
    optional(create_or_clause($, or_alter)),
    ...modifiers,
    ...[kind].flat(),
    optional($._if_not_exists),
    field('name', name),
  ];
}

// OR REPLACE, or either of OR REPLACE and OR ALTER when `or_alter` is set.
export function create_or_clause($, or_alter) {
  return or_alter ? choice($._or_replace, $._or_alter) : $._or_replace;
}

// The `SET TAG tag = 'value', ... | UNSET TAG tag, ...` pair the ALTER
// statements for taggable objects share. Kept apart from
// set_unset_properties because some ALTERs (SESSION) take no tags.
export function set_unset_tags($) {
  return [
    seq($.keyword_set, $.keyword_tag, comma_list($.tag_assignment, true)),
    seq($.keyword_unset, $.keyword_tag, comma_list($.object_reference, true)),
  ];
}

// The `SET <options> | UNSET <names>` alternative pair every ALTER
// object shares. The options set at once are comma-separated unless `spaced`,
// which also takes them separated by spaces. A statement that takes no tags
// should not be spaced without need: the option list takes any word, so a tag
// clause would read as two options instead of an error. A plain function, not a named rule, so callers can
// spread it alongside their own alternatives in one surrounding
// `choice`/`repeat1`.
export function set_unset_properties($, { spaced = false } = {}) {
  const separator = spaced ? optional(',') : ',';
  return [
    seq($.keyword_set, $.option, repeat(seq(separator, $.option))),
    seq($.keyword_unset, comma_list($.identifier, true)),
  ];
}

// The `<type> INTEGRATION` words CREATE, DROP, UNDROP, GRANT, and REVOKE
// share for a typed integration.
export function typed_integration($) {
  return seq(
    choice(
      $.keyword_storage,
      $.keyword_api,
      $.keyword_security,
      $.keyword_notification,
      seq($.keyword_external, $.keyword_access),
    ),
    $.keyword_integration,
  );
}

// A stage path, unquoted (the common form) or single-quoted — Snowflake
// requires the quoted form when the internal path contains spaces or
// characters the bare stage_reference token can't lex (PUT/GET/LIST/
// REMOVE/COPY INTO's stage operand, not the SELECT ... FROM @stage form).
export function stage_reference_or_quoted($) {
  return choice($.stage_reference, alias($._single_quote_string, $.stage_reference));
}

// `;`-terminated statements — the body shape every scripting block and
// the `$$` script share. Snowflake requires the terminator after each
// scripting statement. A plain function, not a named rule: the empty-body
// case would make a named rule match the empty string, which tree-sitter
// rejects outside the start rule. Keeping the terminator mandatory is
// also what keeps statement-initial keywords (BREAK, LET, RETURN, ...)
// out of the AS-less alias slot — with the terminator optional inside a
// body, the state after any completed statement also accepts a fresh
// statement, and LALR merges that with the alias slot's state. DECLARE
// self-terminates (each declaration carries its own `;`) so it takes no
// separator after it.
export function statement_list($) {
  return repeat(choice($.declare_statement, seq($.statement, ';')));
}
