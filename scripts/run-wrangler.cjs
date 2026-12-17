#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const hasConfigFlag = args.some((a) => a === '-c' || a === '--config' || a.startsWith('--config='));

if (!hasConfigFlag && fs.existsSync(path.join(root, 'wrangler.toml'))) {
    args.push('--config', 'wrangler.toml');
}

const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const res = spawnSync(bin, ['wrangler', ...args], {
    cwd: root,
    stdio: 'inherit',
});

process.exit(res.status ?? 1);
