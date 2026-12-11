import assert from 'node:assert/strict';
import test from 'node:test';

import { handlersChangelogDated } from './handlers-changelog.mjs';

test('a promotion needs a dated section for the handlers version', () => {
  const cargo = '[package]\nversion = "0.4.0"\n';
  handlersChangelogDated(cargo, '## [Unreleased]\n\n## [0.4.0](url) - 2026-01-02\n');
  assert.throws(
    () => handlersChangelogDated(cargo, '## [0.4.0](url) - Unreleased\n'),
    /Unreleased/,
  );
  assert.throws(() => handlersChangelogDated(cargo, '## [Unreleased]\n'), /no section/);
});
