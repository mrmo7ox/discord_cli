import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { inject } from 'postject';

const mac = process.platform === 'darwin';
const out = `dist/discord-cli${process.platform === 'win32' ? '.exe' : ''}`;

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/tmp', { recursive: true });

await build({
	entryPoints: ['bin/discord-cli.js'],
	outfile: 'dist/tmp/app.cjs',
	bundle: true,
	minify: true,
	platform: 'node',
	format: 'cjs',
	target: 'node22',
	logOverride: { 'empty-import-meta': 'silent' }
});

writeFileSync(
	'dist/tmp/sea.json',
	JSON.stringify({ main: 'dist/tmp/app.cjs', output: 'dist/tmp/app.blob', disableExperimentalSEAWarning: true, useCodeCache: true })
);
execFileSync(process.execPath, ['--experimental-sea-config', 'dist/tmp/sea.json'], { stdio: 'inherit' });

copyFileSync(process.execPath, out);
chmodSync(out, 0o755);
if (mac) execFileSync('codesign', ['--remove-signature', out]);
await inject(out, 'NODE_SEA_BLOB', readFileSync('dist/tmp/app.blob'), {
	sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
	machoSegmentName: mac ? 'NODE_SEA' : undefined
});
if (mac) execFileSync('codesign', ['--sign', '-', out]);
rmSync('dist/tmp', { recursive: true });
console.log(out);
