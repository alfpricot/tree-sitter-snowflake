import { comma_list, create_or_clause, paren_list, wrapped_in_parenthesis } from '../helpers.js';

// Snowflake Cortex semantic model views — the semantic-layer DDL:
//
//   CREATE [OR REPLACE | OR ALTER] SEMANTIC VIEW [IF NOT EXISTS] name
//     TABLES ( [alias AS] table [PRIMARY KEY (cols)] [UNIQUE (cols) ...]
//              [WITH SYNONYMS ('..')] [COMMENT = '..'] , ... )
//     [RELATIONSHIPS ( name AS alias(cols) REFERENCES alias(cols) , ... )]
//     [FACTS ( [PRIVATE | PUBLIC] alias.col AS expr [...] , ... )]
//     [DIMENSIONS ( [PUBLIC] alias.col AS expr [...] , ... )]
//     [METRICS ( [PRIVATE | PUBLIC] name [USING (rels)] AS expr [...] , ... )]
//     [COMMENT = '..'] [AI_SQL_GENERATION '..'] [AI_QUESTION_CATEGORIZATION '..']
//     [AI_VERIFIED_QUERIES ( name AS ( QUESTION '..' SQL '..' ) , ... )]
//     [[WITH] TAG (...)] [COPY GRANTS]
//
// Snowflake requires the clauses in that order; the grammar takes them in
// any order, the way the rest of its option lists do.
//
// WITH SYNONYMS, QUESTION and SQL stay identifiers/strings rather than
// keywords: they are option-shaped names, and keyword extraction keeps
// them usable as ordinary words everywhere else.

// [visibility] name AS expr [WITH SYNONYMS (..)] [COMMENT = '..'] — a fact
// or a dimension. Facts may be PRIVATE or PUBLIC; dimensions are always
// public, so they take only the PUBLIC word.
function semantic_attribute_rule($, visibility) {
  return prec.right(
    seq(
      optional(field('visibility', visibility)),
      field('name', alias($._semantic_qualified_field, $.field)),
      $.keyword_as,
      field('column', $._expression),
      repeat($.semantic_attribute_option),
    ),
  );
}

// An item may open with PRIVATE or PUBLIC, so both words are keywords at
// the start of a fact, dimension or metric, and keyword extraction would
// take them there even when they begin the name: PUBLIC is Snowflake's
// default schema (`PUBLIC.T2.C2 AS ..`), and a table alias or metric may
// be called public or private. Each word is also accepted as the name's
// first identifier; what follows settles it, since a name continues with
// `.` or AS and a visibility word with the name.
function name_word($) {
  return choice(
    $.identifier,
    alias($.keyword_public, $.identifier),
    alias($.keyword_private, $.identifier),
  );
}

export default {
  create_semantic_view: ($) =>
    prec.right(
      seq(
        $.keyword_create,
        optional(create_or_clause($, true)),
        $.keyword_semantic,
        $.keyword_view,
        optional($._if_not_exists),
        field('name', $.object_reference),
        repeat1(
          choice(
            $.semantic_tables_section,
            $.semantic_relationships_section,
            $.semantic_facts_section,
            $.semantic_dimensions_section,
            $.semantic_metrics_section,
            $.semantic_queries_section,
            $.semantic_view_option,
            $.semantic_extension,
            $._with_tag,
            seq($.keyword_copy, $.keyword_grants),
          ),
        ),
      ),
    ),

  // View-level COMMENT = '..', MAX_STALENESS = n, AI_SQL_GENERATION '..'
  // and AI_QUESTION_CATEGORIZATION '..' — the sections and these options
  // interleave, so they share one repeat.
  semantic_view_option: ($) =>
    choice($.option, seq($.identifier, alias($._single_quote_string, $.literal))),

  // WITH EXTENSION (CA = '..') — the metadata block a view's exported DDL
  // carries after its sections.
  semantic_extension: ($) => seq($.keyword_with, $.keyword_extension, $._paren_options),

  semantic_tables_section: ($) => seq($.keyword_tables, paren_list($.semantic_table, true)),

  semantic_relationships_section: ($) =>
    seq($.keyword_relationships, paren_list($.semantic_relationship, true)),

  semantic_facts_section: ($) => seq($.keyword_facts, paren_list($.semantic_attribute, true)),

  semantic_dimensions_section: ($) =>
    seq($.keyword_dimensions, paren_list(alias($._semantic_dimension, $.semantic_attribute), true)),

  semantic_metrics_section: ($) => seq($.keyword_metrics, paren_list($.semantic_metric, true)),

  semantic_queries_section: ($) =>
    seq($.keyword_ai_verified_queries, paren_list($.semantic_query, true)),

  // [alias AS] table [PRIMARY KEY (cols)] [UNIQUE (cols) ...]
  // [WITH SYNONYMS ('..' , ...)] [COMMENT = '..'] — the alias is optional:
  // one generation of scripted semantic views names the table directly.
  semantic_table: ($) =>
    prec.right(
      seq(
        optional(seq(field('alias', $.identifier), $.keyword_as)),
        field('table', $.object_reference),
        optional(seq($.keyword_primary, $.keyword_key, paren_list($.identifier, true))),
        repeat(seq($.keyword_unique, paren_list($.identifier, true))),
        repeat($.semantic_attribute_option),
      ),
    ),

  // name AS alias(cols) REFERENCES alias(cols)
  semantic_relationship: ($) =>
    seq(
      field('name', $.identifier),
      $.keyword_as,
      seq(field('source', $.identifier), paren_list($.identifier, true)),
      $.keyword_references,
      seq(field('target', $.identifier), paren_list($.identifier, true)),
    ),

  // object_reference '.' identifier, as in _qualified_field, with the
  // reference's first part taken from name_word.
  _semantic_qualified_field: ($) =>
    seq(
      optional(seq(alias($._semantic_object_reference, $.object_reference), '.')),
      field('name', $.identifier),
    ),

  _semantic_object_reference: ($) =>
    choice(
      seq(
        field('database', name_word($)),
        '.',
        field('schema', $.identifier),
        '.',
        field('name', $.identifier),
      ),
      seq(field('schema', name_word($)), '.', field('name', $.identifier)),
      field('name', name_word($)),
    ),

  // A fact: [PRIVATE | PUBLIC] alias.col AS expr [options]
  semantic_attribute: ($) =>
    semantic_attribute_rule($, choice($.keyword_private, $.keyword_public)),

  // A dimension: [PUBLIC] alias.col AS expr [options]
  _semantic_dimension: ($) => semantic_attribute_rule($, $.keyword_public),

  // [PRIVATE | PUBLIC] name [USING (relationships)] AS expr [options] —
  // the name is plain or, in the alias-less generation, qualified
  // (TABLE.COL AS SUM(..) - SUM(..)).
  semantic_metric: ($) =>
    prec.right(
      seq(
        optional(field('visibility', choice($.keyword_private, $.keyword_public))),
        field('name', choice(name_word($), alias($._semantic_qualified_field, $.field))),
        optional(seq($.keyword_using, paren_list($.identifier, true))),
        $.keyword_as,
        field('value', $._expression),
        repeat($.semantic_attribute_option),
      ),
    ),

  // name AS ( QUESTION '..' [ONBOARDING_QUESTION false] SQL '..' )
  // — the attribute values are strings in practice, but booleans and
  // numbers are accepted too (a literal covers all three).
  semantic_query: ($) =>
    seq(
      field('name', $.identifier),
      $.keyword_as,
      wrapped_in_parenthesis(repeat1(seq($.identifier, $.literal))),
    ),

  // SEMANTIC_VIEW( name [METRICS items | FACTS items] [DIMENSIONS items]
  //   [WHERE predicate] ) — the FROM-clause source that queries a
  // semantic view. Items are names, `table.*`, or expressions, each with
  // an optional alias. The clauses are taken in any order, as in CREATE.
  semantic_view_source: ($) =>
    seq(
      $._semantic_view_open,
      field('name', $.object_reference),
      repeat(choice($.semantic_view_clause, $.where)),
      ')',
    ),

  // `SEMANTIC_VIEW(` as one token. SEMANTIC_VIEW is not reserved, and a
  // keyword valid at the start of a relation would take every table named
  // `semantic_view`, since keyword extraction prefers the keyword wherever
  // both fit. Taking the `(` into the token makes the source apply only
  // when the parenthesis follows; a bare word stays an identifier.
  _semantic_view_open: (_) =>
    token(seq(/[sS][eE][mM][aA][nN][tT][iI][cC]_[vV][iI][eE][wW]/, /\s*/, '(')),

  semantic_view_clause: ($) =>
    seq(choice($.keyword_metrics, $.keyword_facts, $.keyword_dimensions), comma_list($.term, true)),

  // WITH SYNONYMS ('..' , ...), COMMENT = '..' and [WITH] TAG (...)
  semantic_attribute_option: ($) =>
    choice(
      seq(
        $.keyword_with,
        $.identifier,
        optional('='),
        paren_list(alias($._single_quote_string, $.literal), true),
      ),
      $._with_tag,
      $.option,
    ),
};
