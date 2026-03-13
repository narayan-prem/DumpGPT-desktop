#!/usr/bin/env node

const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');

const appRoot = join(__dirname, '..');
const mainEntry = join(appRoot, 'dist', 'main', 'index.js');

if (!existsSync(mainEntry)) {
  console.error('DumpGPT is not built yet. Run `npm run build` first.');
  process.exit(1);
}

let electronBinary;
try {
  electronBinary = require('electron');
} catch (error) {
  console.error('Electron runtime is missing. Reinstall the package with npm.');
  process.exit(1);
}

const child = spawn(electronBinary, [appRoot], {
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
