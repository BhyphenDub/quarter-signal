#!/usr/bin/env node

/**
 * Runs the enhancement scripts sequentially and reports real exit codes.
 * The previous version spawned children without awaiting them, so it could
 * print success while a script was still running (or had failed).
 */

import path from 'path';
import { spawn } from 'child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const STEPS = [
  ['auto-document.js', 'Documentation'],
  ['code-quality-enhancer.js', 'Code quality setup'],
  ['test-coverage-enhancer.js', 'Test coverage'],
  ['run-tests.js', 'Test suite'],
];

function run(script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', script)], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
}

let failed = false;
for (const [script, label] of STEPS) {
  console.log(`\n=== ${label} (${script}) ===`);
  const code = await run(script);
  if (code !== 0) {
    console.error(`${label} failed with exit code ${code}`);
    failed = true;
    break;
  }
}
if (failed) process.exitCode = 1;
else console.log('\nAll enhancement steps completed successfully.');
