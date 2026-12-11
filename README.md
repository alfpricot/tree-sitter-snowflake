# tree-sitter-snowflake

[![Verify](https://github.com/alfpricot/tree-sitter-snowflake/actions/workflows/verify.yml/badge.svg?branch=dev)](https://github.com/alfpricot/tree-sitter-snowflake/actions/workflows/verify.yml) [![crates.io](https://img.shields.io/crates/v/tree-sitter-snowflake)](https://crates.io/crates/tree-sitter-snowflake) [![crates.io](https://img.shields.io/crates/v/snowflake-handlers)](https://crates.io/crates/snowflake-handlers) [![npm](https://img.shields.io/npm/v/tree-sitter-snowflake)](https://www.npmjs.com/package/tree-sitter-snowflake) [![PyPI](https://img.shields.io/pypi/v/tree-sitter-snowflake)](https://pypi.org/project/tree-sitter-snowflake/)

A [tree-sitter](https://tree-sitter.github.io/tree-sitter/) grammar for Snowflake SQL, written from scratch (see `NOTICE`). It covers Snowflake only: no other SQL dialect and no fallback. Input it cannot parse shows up as `ERROR` or `MISSING` nodes you can count, not as a quiet guess in some other dialect. See [Syntax coverage](docs/SYNTAX_COVERAGE.md) for the supported statements.

## Installation

```sh
cargo add tree-sitter-snowflake tree-sitter
npm install tree-sitter-snowflake
pip install tree-sitter-snowflake
go get github.com/alfpricot/tree-sitter-snowflake/v2@latest
```

The Go module path ends in `/v2` for the 2.x releases, and the module proxy serves 2.x starting with the first release after 2.2.0; earlier 2.x tags used the path without the suffix, which Go rejects, so `go get` without `/v2` stops at 1.0.1. The Python package is on [PyPI](https://pypi.org/project/tree-sitter-snowflake/) starting with 2.1.0.

The optional [`snowflake-handlers`](snowflake-handlers/README.md) companion, for extracting and parsing embedded procedure and function bodies, is on crates.io as well: `cargo add snowflake-handlers`.

### Requirements

The Rust crate compiles the committed C parser through `cc`, so it needs a C compiler and Rust 1.85 or later; the `snowflake-handlers` crate needs Rust 1.90 or later. The Go module needs Go 1.26 or later and cgo. The Python package needs Python 3.11 or later. The Node package declares `tree-sitter` ^0.25 as an optional peer dependency. It ships prebuilt addons for Linux and Windows on x64; where none matches, the install builds from source and needs a C/C++ toolchain.

## Usage

```rust
let mut parser = tree_sitter::Parser::new();
parser.set_language(&tree_sitter_snowflake::LANGUAGE.into())?;
let tree = parser.parse("SELECT 1;", None);
```

```js
import Snowflake from 'tree-sitter-snowflake';

const program = Snowflake.nodeTypeInfo?.find((node) => node.type === 'program');
console.log(program?.children?.types);
```

```python
import tree_sitter_snowflake
from tree_sitter import Language, Parser

parser = Parser(Language(tree_sitter_snowflake.language()))
tree = parser.parse(b"SELECT 1;")
```

```go
import (
	tree_sitter_snowflake "github.com/alfpricot/tree-sitter-snowflake/v2/bindings/go"
	tree_sitter "github.com/tree-sitter/go-tree-sitter"
)

parser := tree_sitter.NewParser()
defer parser.Close()
if err := parser.SetLanguage(tree_sitter.NewLanguage(tree_sitter_snowflake.Language())); err != nil {
	panic(err)
}
tree := parser.Parse([]byte("SELECT 1;"), nil)
defer tree.Close()
```

`nodeTypeInfo` holds the entries from `src/node-types.json`, or is `undefined` where that file cannot be read; an entry's optional `children` property is an object with `multiple`, `required`, and `types` properties, not an array, and leaf entries can omit both `fields` and `children`.

Procedure and function bodies in JavaScript, Python, Java, and Scala are exposed as nodes; the companion [`snowflake-handlers`](snowflake-handlers/README.md) crate extracts and parses them. See [Embedded bodies](docs/EMBEDDED_BODIES.md) and [Consumer integration](docs/CONSUMER_INTEGRATION.md).

## How to contribute

Branch from `dev`. Build with `npm ci --ignore-scripts && npm rebuild tree-sitter-cli && npx --no-install tree-sitter generate && cargo build`, run the checks listed in [CONTRIBUTING.md](CONTRIBUTING.md), and open a pull request against `dev`. For how the pieces fit together, see [ARCHITECTURE.md](ARCHITECTURE.md).

## License

MIT — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
