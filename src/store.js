import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isSea } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { UserError } from './api.js';

export const dir = () => process.env.DISCORD_CLI_HOME || join(homedir(), '.discord-cli');
const file = () => join(dir(), 'config.json');
const lock = () => join(dir(), 'run.pid');

const ENV_FILE = isSea() ? join(dirname(process.execPath), '.env') : fileURLToPath(new URL('../.env', import.meta.url));

export function loadEnv(path = ENV_FILE) {
	try {
		process.loadEnvFile(path);
	} catch (e) {
		if (e.code !== 'ENOENT') throw new UserError(`The .env file can't be read: ${path}`);
	}
}

export const envToken = () => (process.env.DISCORD_TOKEN ?? '').trim();
export const getToken = () => envToken() || load().token;

export function load() {
	let text;
	try {
		text = readFileSync(file(), 'utf8');
	} catch (e) {
		if (e.code === 'ENOENT') return { token: '', account: '', servers: [] };
		throw e;
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new UserError(`The settings file is damaged: ${file()}`);
	}
}

export function note(what, data) {
	const path = join(dir(), 'video.log');
	try {
		mkdirSync(dir(), { recursive: true, mode: 0o700 });
		let old = '';
		try {
			old = readFileSync(path, 'utf8').slice(-50_000);
		} catch {}
		writeFileSync(path, `${old}${new Date().toISOString()} ${what} ${JSON.stringify(data)}\n`, { mode: 0o600 });
	} catch {}
}

export function update(change) {
	const config = load();
	change(config);
	mkdirSync(dir(), { recursive: true, mode: 0o700 });
	const tmp = `${file()}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
	renameSync(tmp, file());
	return config;
}

export const updateServer = (id, values) =>
	update((c) => {
		const s = c.servers.find((x) => x.guild === id);
		if (s) Object.assign(s, values);
	});

function alive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return e.code === 'EPERM';
	}
}

export function takeLock() {
	mkdirSync(dir(), { recursive: true, mode: 0o700 });
	for (let i = 0; i < 2; i++) {
		try {
			writeFileSync(lock(), String(process.pid), { flag: 'wx' });
			return () => rmSync(lock(), { force: true });
		} catch (e) {
			if (e.code !== 'EEXIST') throw e;
			const pid = Number(readFileSync(lock(), 'utf8'));
			if (pid && alive(pid)) throw new UserError('discord-cli is already running in another window.');
			rmSync(lock(), { force: true });
		}
	}
	throw new UserError("Couldn't start. Try again.");
}
