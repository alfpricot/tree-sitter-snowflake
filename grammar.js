import keyword_rules from './grammar/keywords.js';
import type_rules from './grammar/types.js';
import column_list_rules from './grammar/column-lists.js';
import expression_rules from './grammar/expressions.js';
import scripting_rules from './grammar/scripting.js';
import statement_rules from './grammar/statements/index.js';
import { merge_rules } from './grammar/helpers.js';

export default grammar({
  name: 'snowflake',

  extras: ($) => [/\s/, $.comment, $.marginalia],

  externals: ($) => [
    $._dollar_quote_start,
    $._dollar_quote_content,
    $._dollar_quote_end,
    $._semantic_view_word,
    $._date_word,
    $._time_word,
    $._timestamp_word,
  ],

  // Every entry arbitrates a real fork the parser must carry a few tokens
  // before it can settle; tree-sitter reports any that stop being needed
  // as "unnecessary conflicts" on generate, and those are removed.
  conflicts: ($) => [
    // `CREATE EVENT TABLE ...` — with a column list or a query, or bare;
    // settled by what follows the name.
    [$._create_table_definition, $._create_bare_event_table],
    // `CREATE TEMPORARY ...` — the modifier list belongs to a table or a
    // routine; settled by the object keyword that follows it.
    [$._create_table_definition, $.create_procedure, $.create_function],
    // `CREATE SECURE TEMPORARY ...` — a view or a routine; settled by the
    // object keyword that follows the modifiers.
    [$.create_view, $.create_procedure, $.create_function],
    // `CREATE LOCAL TEMPORARY ...` — a table's modifier list or a view's
    // scoped temporary modifier; settled by TABLE or VIEW after it.
    [$._create_table_definition, $.create_view],
    // `a.b` — the prefix of a qualified column vs. an object reference.
    [$.object_reference, $._qualified_field],
    // `a.b.c` — how many parts belong to the reference.
    [$.object_reference],
    // `x BETWEEN a AND b` vs. `x BETWEEN (a AND b)`.
    [$.between_expression, $.binary_expression],
    // `v -> w IN (...)` — the lambda body vs. the arrow's right operand
    // continuing as an IN or a BETWEEN; settled by the token after the
    // body.
    [$.lambda_expression, $.binary_expression],
    [$.lambda_expression, $.between_expression],
    [$.lambda_expression, $.binary_expression, $.between_expression],
    [$.lambda_expression, $.semi_structured],
    [$.lambda_expression, $.cast_expression],
    // `(dept)` — a parenthesized expression or a lambda parameter list;
    // settled by whether `->` follows the `)`.
    [$._qualified_field, $.lambda_parameter],
    // `v:"key"` — a quoted path key may reduce as the key or as a fresh
    // identifier, one token into the path.
    [$._semi_structured_key, $.identifier],
    // `a.b.c` in a semantic item's name, whose first part may be the
    // PUBLIC or PRIVATE word: how many parts belong to the reference.
    [$._semantic_object_reference],
    // `T.COL AS SUM(..) - SUM(..)` — a semantic metric's qualified-field
    // name vs. the same shape starting its expression value.
    [$._semantic_qualified_field, $.semantic_metric],
    // `GRANT ... ON <kind> <ref>` — the kind may be an identifier, which
    // is also how a bare reference begins.
    [$.object_reference, $.object_kind],
    // `$$ DECLARE ... $$` — a self-terminated DECLARE closes the `;`
    // list or stands as the script's single statement; the trees are
    // identical either way.
    [$.statement, $.dollar_quoted_script],
    // `prior` — the PRIOR operator vs. a column of that name; settled by
    // whether an operand follows.
    [$._prior_field, $.unary_expression],
    // `DROP PROCEDURE p` — a routine drop with an argument signature vs.
    // the generic shape; settled by whether `(` follows the name.
    [$.object_kind, $._routine_object_kind],
    // `a JOIN b JOIN c ...` — the second join nests inside the first or
    // follows it; ON / USING conditions that need nesting force it, and the
    // join rule's dynamic precedence prefers the sequence otherwise.
    [$.join],
    // `GRANT ... ON ALL EXTERNAL ...` — a word of a singular kind vs. of a
    // plural one; settled by where IN arrives.
    [$._multi_word_object_kind, $._kind_word],
    [$._kind_word, $.object_kind],
    // `DROP DATABASE role` or `GRANT ... ON DATABASE role` — a database named
    // `role` vs. the DATABASE ROLE kind; settled by whether a name follows.
    [$._database_kind, $._database_role_kind],
    // `CREATE DATABASE ROLE r` — the DATABASE ROLE kind vs. a database named
    // `role`; settled by whether a name follows.
    [$.create_database_role, $._role_as_name],
    // `f(x) FROM first` — the NTH_VALUE direction vs. a FROM clause naming a
    // table `first`; settled by whether OVER follows.
    [$._expression, $.window_function],
    // `ALTER REPLICATION GROUP g ADD a.b TO ...` — object names or accounts;
    // settled by the list named after TO.
    [$.object_reference, $.account_identifier],
  ],

  precedences: (_) => [
    [
      'postfix',
      'unary_sign',
      'binary_times',
      'binary_plus',
      'binary_other',
      'binary_in',
      'binary_relation',
      'binary_is',
      'pattern_matching',
      'between',
      'unary_not',
      'clause_connective',
      'clause_disjunctive',
    ],
  ],

  inline: ($) => [$._policy_kind],

  word: ($) => $._identifier,

  rules: merge_rules(
    {
      // A Snowflake script: statements separated by a mandatory `;`, with
      // the terminator optional only on the final statement. Snowflake
      // requires the separator between statements, and keeping it mandatory
      // is what keeps statement-initial keywords from contending with the
      // AS-less alias slot — do not make it optional for convenience.
      program: ($) => seq(repeat(seq($.statement, ';')), optional($.statement)),

      // `--` and `//` line comments; Snowflake accepts both spellings.
      comment: (_) => token(choice(/--[^\n]*/, /\/\/[^\n]*/)),
      // The block comment is a plain regex because Snowflake's block
      // comments do NOT nest — the first `*/` closes the comment — unlike
      // T-SQL's, which is why this grammar needs no external scanner for
      // them. (Verified against Snowflake's documentation.)
      marginalia: (_) => token(/\/\*([^*]|\*+[^*/])*\*+\//),
    },
    keyword_rules,
    type_rules,
    column_list_rules,
    expression_rules,
    scripting_rules,
    statement_rules,
  ),
});
