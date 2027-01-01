import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { getAsset, getRawAsset, isSea } from 'node:sea';
import { UserError } from './api.js';
import { dir as home } from './store.js';

let loaded;
export const used = () => !!loaded;

function unpack() {
	const { id, files, audify, davey } = JSON.parse(getAsset('native.json', 'utf8'));
	const dir = join(home(), 'lib', id);
	mkdirSync(dir, { recursive: true });
	for (const name of files) {
		const path = join(dir, name);
		const data = Buffer.from(getRawAsset(name));
		let same = false;
		try {
			same = readFileSync(path).equals(data);
		} catch {}
		if (!same) writeFileSync(path, data, { mode: 0o700 });
	}
	const open = (name) => {
		const m = { exports: {} };
		process.dlopen(m, join(dir, name));
		return m.exports;
	};
	return { ...open(audify), ...open(davey), rnnoise: Buffer.from(getRawAsset('rnnoise.wasm')) };
}

function installed() {
	const require = createRequire(import.meta.url);
	return { ...require('audify'), ...require('@snazzah/davey'), rnnoise: readFileSync(require.resolve('@jitsi/rnnoise-wasm/dist/rnnoise.wasm')) };
}

export function native() {
	try {
		return (loaded ??= isSea() ? unpack() : installed());
	} catch (e) {
		const hint = process.platform === 'linux' ? ' Install libasound2 and libpulse0.' : '';
		throw new UserError(`Sound can't start on this computer.${hint} (${String(e.message).split('\n')[0]})`);
	}
}
