#!/usr/bin/env node

/** Run the repository test suite from its own root, independent of cwd. */

import path from 'path';
import { spawn } from 'child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const child = spawn('npm', ['test'], { cwd: ROOT, stdio: 'inherit' });
child.on('error', (error) => {
  console.error('Failed to start test process:', error.message);
  process.exit(1);
});
child.on('close', (code) => {
  console.log(code === 0 ? '\nAll tests passed.' : `\nTests failed with exit code ${code}.`);
  process.exitCode = code ?? 1;
});
