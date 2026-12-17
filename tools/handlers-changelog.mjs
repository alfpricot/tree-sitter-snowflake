// Fails a promotion whose snowflake-handlers version has no dated CHANGELOG
// section. release.yml refuses to tag an undated section, and by then the
// crate is already published, so Verify checks it on the pull request into main.
//
//   node tools/handlers-changelog.mjs
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * @param {string} cargoToml
 * @param {string} changelog
 */
export function handlersChangelogDated(cargoToml, changelog) {
  const version = cargoToml.match(/^version\s*=\s*"([^"]+)"\s*$/m)?.[1];
  assert(version, 'snowflake-handlers/Cargo.toml has no version');
  const heading = changelog.split(/\r?\n/).find((line) => line.startsWith(`## [${version}]`));
  assert(heading, `snowflake-handlers/CHANGELOG.md has no section for ${version}`);
  assert(
    !/Unreleased\s*$/.test(heading),
    `snowflake-handlers/CHANGELOG.md still says Unreleased for ${version}; date it before the release`,
  );
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  handlersChangelogDated(
    readFileSync('snowflake-handlers/Cargo.toml', 'utf8'),
    readFileSync('snowflake-handlers/CHANGELOG.md', 'utf8'),
  );
  console.log('The snowflake-handlers changelog section is dated');
}
