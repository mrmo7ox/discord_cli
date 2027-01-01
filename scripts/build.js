import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { inject } from 'postject';

const dist = process.argv[2] ?? 'dist';
const mac = process.platform === 'darwin';
const out = `${dist}/discord-cli${process.platform === 'win32' ? '.exe' : ''}`;

rmSync(out, { force: true });
rmSync(`${dist}/tmp`, { recursive: true, force: true });
mkdirSync(`${dist}/tmp`, { recursive: true });

await build({
	entryPoints: ['bin/discord-cli.js'],
	outfile: `${dist}/tmp/app.cjs`,
	bundle: true,
	minify: true,
	platform: 'node',
	format: 'cjs',
	target: 'node22',
	logOverride: { 'empty-import-meta': 'silent' }
});

const sound = 'node_modules/audify/build/Release';
const scope = 'node_modules/@snazzah';
const wanted = { win32: /\.(node|dll)$/, linux: /\.node$|\.so\.\d+$/, darwin: /\.node$|\.\d+\.dylib$/ }[process.platform];
const parts = readdirSync(sound).filter((f) => wanted.test(f) && !/\d+\.\d+\.\d+/.test(f)).map((f) => [f, join(sound, f)]);
const privacy = readdirSync(scope)
	.filter((d) => d.startsWith(`davey-${process.platform}-${process.arch}`) && !d.endsWith('musl'))
	.flatMap((d) => readdirSync(join(scope, d)).filter((f) => f.endsWith('.node')).map((f) => [f, join(scope, d, f)]));
if (!parts.length || !privacy.length) throw new Error('sound files are missing, run npm install');
const files = [...parts, privacy[0]];
const id = files.reduce((h, [, path]) => h.update(readFileSync(path)), createHash('sha256')).digest('hex').slice(0, 16);
writeFileSync(`${dist}/tmp/native.json`, JSON.stringify({ id, files: files.map(([name]) => name), audify: 'audify.node', davey: privacy[0][0] }));

writeFileSync(
	`${dist}/tmp/sea.json`,
	JSON.stringify({ main: `${dist}/tmp/app.cjs`, output: `${dist}/tmp/app.blob`, disableExperimentalSEAWarning: true, useCodeCache: true, assets: { 'rnnoise.wasm': 'node_modules/@jitsi/rnnoise-wasm/dist/rnnoise.wasm', 'native.json': `${dist}/tmp/native.json`, ...Object.fromEntries(files) } })
);
execFileSync(process.execPath, ['--experimental-sea-config', `${dist}/tmp/sea.json`], { stdio: 'inherit' });

copyFileSync(process.execPath, out);
chmodSync(out, 0o755);
if (mac) execFileSync('codesign', ['--remove-signature', out]);
await inject(out, 'NODE_SEA_BLOB', readFileSync(`${dist}/tmp/app.blob`), {
	sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
	machoSegmentName: mac ? 'NODE_SEA' : undefined
});
if (mac) execFileSync('codesign', ['--sign', '-', out]);
rmSync(`${dist}/tmp`, { recursive: true });
console.log(out);
