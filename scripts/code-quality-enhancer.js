#!/usr/bin/env node

/**
 * Code-quality enhancer.
 * Source documentation is handled by auto-document.js (safe, idempotent).
 * This script only installs missing config/suggestion files and never rewrites
 * source code, so it cannot corrupt function signatures.
 */

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(import.meta.dirname, '..');
const at = (rel) => path.join(ROOT, rel);

const ESLINT_CONFIG = `{
  "extends": ["eslint:recommended"],
  "parserOptions": { "ecmaVersion": 2022, "sourceType": "module" },
  "env": { "browser": true, "es2022": true, "node": true },
  "rules": {
    "indent": ["error", 2],
    "quotes": ["error", "single"],
    "semi": ["error", "always"],
    "no-unused-vars": "warn",
    "no-console": "warn",
    "no-var": "error",
    "prefer-const": "error",
    "eqeqeq": "error",
    "curly": "error",
    "no-undef": "error"
  }
}
`;

const TEST_SUGGESTIONS = `# Test Coverage Suggestions

## Missing Test Coverage Areas

1. **Store Class Methods** - risk validation, portfolio calculation, persistence
2. **Multi-Market Desk** - venue switching, settlement errors, asset switching
3. **API Routes** - invalid inputs, authorization, rate limiting
4. **Domain Logic** - forecast edge cases, probability boundaries, fill errors

## Recommended Test Strategies

1. Unit tests with mocked venue feeds
2. Integration tests for data flow through the API
3. End-to-end tests for full 15-minute market cycles
`;

function ensure(filePath, content, label) {
  if (fs.existsSync(filePath)) {
    console.log(`skip ${label}: already exists`);
    return;
  }
  fs.writeFileSync(filePath, content);
  console.log(`created ${label}`);
}

ensure(at('.eslintrc.json'), ESLINT_CONFIG, '.eslintrc.json');
ensure(at('TEST_COVERAGE_SUGGESTIONS.md'), TEST_SUGGESTIONS, 'TEST_COVERAGE_SUGGESTIONS.md');
console.log('Code-quality setup complete. Run `npx eslint server src shared tests scripts` to lint.');
