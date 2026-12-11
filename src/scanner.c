// External scanner for tree-sitter-snowflake.
//
// Its main job is the dollar-quoted string (`$$ ... $$`): the content can
// contain anything, including the grammar's own operators and unbalanced
// quotes, so no regular expression can match it. It also emits the leading
// word of two constructs only when the right character follows it (see
// "Words checked by lookahead" below). Adapted from
// DerekStride/tree-sitter-sql's scanner (MIT, copyright 2021 Derek
// Stride) — see NOTICE.
//
// Snowflake supports only the bare `$$` delimiter, not PostgreSQL's
// `$tag$` form (verified against Snowflake's documentation), so this
// scanner carries no tag state and needs no serialization.
//
// Three tokens, produced only where the grammar declares them valid:
//
//   DOLLAR_QUOTE_START   the opening `$$`
//   DOLLAR_QUOTE_CONTENT the raw text up to the closing `$$` — valid only
//                        inside a foreign-language body and inside an
//                        ordinary dollar-quoted string literal, where the
//                        whole span is one opaque node
//   DOLLAR_QUOTE_END     the closing `$$`
//
// A `LANGUAGE SQL` body does NOT use the content token: the grammar
// parses statements between the delimiters, so the scanner is simply
// never called with CONTENT valid there, and the statements lex
// normally.
//
// When both START and END are valid at one position — a nested `$$` body
// inside a `$$` script (EXECUTE IMMEDIATE $$ CREATE PROCEDURE ...
// LANGUAGE JAVASCRIPT AS $$ ... $$ ... $$) — START is checked first and
// wins, which is always the correct reading: the outer end tag is only
// reachable where a new statement could start, and no Snowflake
// statement begins with `$`.
//
// Words checked by lookahead:
//
//   SEMANTIC_VIEW_WORD   `SEMANTIC_VIEW` when the next non-space character
//                        is `(` — the FROM-clause source
//   DATE_WORD, TIME_WORD, TIMESTAMP_WORD
//                        the type word of a typed constant (`DATE '...'`)
//                        when the next non-space character is `'`
//
// None of these words is reserved. A keyword the parser accepts at the
// start of a relation or an expression would take every table or column
// of that name, since keyword extraction prefers the keyword wherever both
// fit. Checking the next character here keeps a bare `semantic_view` or
// `date` an identifier while the word still becomes its own node a
// highlight query can capture. The token covers the word only; the `(` or
// the string is lexed normally after it.
#include "tree_sitter/parser.h"
#include <string.h>
#include <wctype.h>

enum TokenType {
  DOLLAR_QUOTE_START,
  DOLLAR_QUOTE_CONTENT,
  DOLLAR_QUOTE_END,
  SEMANTIC_VIEW_WORD,
  DATE_WORD,
  TIME_WORD,
  TIMESTAMP_WORD,
};

void *tree_sitter_snowflake_external_scanner_create(void) { return NULL; }
void tree_sitter_snowflake_external_scanner_destroy(void *payload) { (void)payload; }
unsigned tree_sitter_snowflake_external_scanner_serialize(void *payload, char *buffer) {
  (void)payload;
  (void)buffer;
  return 0;
}
void tree_sitter_snowflake_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
  (void)payload;
  (void)buffer;
  (void)length;
}

static inline bool is_space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' || c == '\v';
}

// Matches a bare `$$` at the current position.
static bool scan_dollar_dollar(TSLexer *lexer) {
  if (lexer->lookahead != '$') {
    return false;
  }
  lexer->advance(lexer, false);
  if (lexer->lookahead != '$') {
    return false;
  }
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  return true;
}

static inline bool is_word_char(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' ||
         c == '$';
}

// Longest word any lookahead-checked token matches (`semantic_view`).
#define MAX_CHECKED_WORD 13

// Reads one unquoted word at the current position into `word`, lowercased,
// and marks the token end after it. Returns false when the word is empty or
// longer than any word this scanner checks, which none of them can match.
static bool scan_word(TSLexer *lexer, char *word) {
  if (!((lexer->lookahead >= 'a' && lexer->lookahead <= 'z') ||
        (lexer->lookahead >= 'A' && lexer->lookahead <= 'Z') || lexer->lookahead == '_')) {
    return false;
  }
  unsigned length = 0;
  while (is_word_char(lexer->lookahead)) {
    if (length == MAX_CHECKED_WORD) {
      return false;
    }
    word[length++] = (char)towlower(lexer->lookahead);
    lexer->advance(lexer, false);
  }
  word[length] = '\0';
  lexer->mark_end(lexer);
  return true;
}

// Skips whitespace past the marked token end and reports whether the next
// character is `expected`. The skipped text is not part of the token.
static bool followed_by(TSLexer *lexer, int32_t expected) {
  while (is_space(lexer->lookahead)) {
    lexer->advance(lexer, false);
  }
  return lexer->lookahead == expected;
}

static bool scan_checked_word(TSLexer *lexer, const bool *valid_symbols) {
  char word[MAX_CHECKED_WORD + 1];
  if (!scan_word(lexer, word)) {
    return false;
  }
  if (valid_symbols[SEMANTIC_VIEW_WORD] && strcmp(word, "semantic_view") == 0) {
    if (followed_by(lexer, '(')) {
      lexer->result_symbol = SEMANTIC_VIEW_WORD;
      return true;
    }
    return false;
  }
  enum TokenType type;
  if (strcmp(word, "date") == 0) {
    type = DATE_WORD;
  } else if (strcmp(word, "time") == 0) {
    type = TIME_WORD;
  } else if (strcmp(word, "timestamp") == 0) {
    type = TIMESTAMP_WORD;
  } else {
    return false;
  }
  if (valid_symbols[type] && followed_by(lexer, '\'')) {
    lexer->result_symbol = type;
    return true;
  }
  return false;
}

bool tree_sitter_snowflake_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
  (void)payload;

  if (valid_symbols[DOLLAR_QUOTE_START]) {
    while (is_space(lexer->lookahead)) {
      lexer->advance(lexer, true);
    }
    if (lexer->lookahead == '$') {
      if (scan_dollar_dollar(lexer)) {
        lexer->result_symbol = DOLLAR_QUOTE_START;
        return true;
      }
      // A lone `$` starts a session variable or a positional reference,
      // which the grammar lexes itself. The probe has consumed it, so no
      // later check may run from here: `$date '...'` would otherwise come
      // out as a typed constant whose type word starts at the `$`.
      return false;
    }
  }

  if (valid_symbols[DOLLAR_QUOTE_END]) {
    // Where content may also follow (a body that can be empty), leading
    // whitespace belongs to the content, so it is not skipped here.
    if (!valid_symbols[DOLLAR_QUOTE_CONTENT]) {
      while (is_space(lexer->lookahead)) {
        lexer->advance(lexer, true);
      }
    }
    if (scan_dollar_dollar(lexer)) {
      lexer->result_symbol = DOLLAR_QUOTE_END;
      return true;
    }
  }

  // During error recovery every symbol is valid at once; the dollar-quote
  // content would otherwise run here too, so the word check is skipped
  // whenever content is valid.
  if (!valid_symbols[DOLLAR_QUOTE_CONTENT] &&
      (valid_symbols[SEMANTIC_VIEW_WORD] || valid_symbols[DATE_WORD] || valid_symbols[TIME_WORD] ||
       valid_symbols[TIMESTAMP_WORD])) {
    while (is_space(lexer->lookahead)) {
      lexer->advance(lexer, true);
    }
    return scan_checked_word(lexer, valid_symbols);
  }

  if (valid_symbols[DOLLAR_QUOTE_CONTENT]) {
    // The content starts exactly where the opening delimiter ended —
    // leading whitespace belongs to the content, so nothing is skipped
    // and every byte between the delimiters lands in the token. A lone
    // `$` (a `$1` positional reference, a `$var` in reconstructed
    // JavaScript, `$1***$2` in a regex replacement) is part of the
    // content: only an adjacent `$` pair closes it. An empty run (`$$`
    // immediately followed by `$$`) returns false so the grammar's
    // optional-content alternative can reduce instead — a zero-width
    // token is not a thing the parser accepts.
    bool advanced = false;
    while (true) {
      if (lexer->eof(lexer)) {
        return false;
      }
      if (lexer->lookahead == '$') {
        // Tentatively end the token before this `$`; if the next byte is
        // also `$`, the pair is the closing delimiter and the mark stands.
        lexer->mark_end(lexer);
        lexer->advance(lexer, false);
        if (lexer->lookahead == '$') {
          if (!advanced) {
            return false;
          }
          lexer->result_symbol = DOLLAR_QUOTE_CONTENT;
          return true;
        }
        advanced = true;
        continue;
      }
      lexer->advance(lexer, false);
      advanced = true;
    }
  }

  return false;
}
