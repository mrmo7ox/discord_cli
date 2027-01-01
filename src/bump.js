import { lastBump, sendBump, UserError } from './api.js';
import { awake, pickWait } from './schedule.js';
import { getToken, load, updateServer } from './store.js';

const RETRY = 15 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function bump(token, s, { tries = 8, every = 3000 } = {}) {
	const before = await lastBump(token, s.channel);
	await sendBump(token, s);
	for (let i = 0; i < tries; i++) {
		await sleep(every);
		const now = await lastBump(token, s.channel);
		if (now && now.id !== before?.id) return now;
	}
	return null;
}

const counted = (s, b) => ({ lastId: b.id, nextAt: b.at + pickWait(s), problem: '' });

export async function bumpNow(token, s, options) {
	const done = await bump(token, s, options);
	if (!done) throw new UserError("DISBOARD didn't confirm the bump. The server may still be in its 2-hour wait, or /bump isn't allowed in this channel.");
	updateServer(s.guild, { ...counted(s, done), bumps: (s.bumps ?? 0) + 1 });
	return done;
}

export async function check(token, s, say, options) {
	if (s.paused || (s.nextAt ?? 0) > Date.now()) return;
	try {
		const last = await lastBump(token, s.channel);
		if (last && last.id !== s.lastId) {
			const next = counted(s, last);
			updateServer(s.guild, next);
			if (next.nextAt > Date.now())
				return say(s, `already bumped${last.by ? ` by ${last.by}` : ''}, next one at ${new Date(next.nextAt).toLocaleTimeString()}`);
		}
		if (!awake(s)) return;
		const done = await bump(token, s, options);
		if (!done) throw new UserError("DISBOARD didn't confirm the bump.");
		const next = counted(s, done);
		updateServer(s.guild, { ...next, bumps: (s.bumps ?? 0) + 1 });
		say(s, `bumped, next one at ${new Date(next.nextAt).toLocaleTimeString()}`);
	} catch (e) {
		if (e.status === 401 || e.name !== 'UserError') throw e;
		const wait = Math.max(RETRY, e.retryAfter * 1000);
		updateServer(s.guild, { nextAt: Date.now() + wait, problem: e.message });
		say(s, `${e.message} Trying again in ${Math.round(wait / 60_000)} minutes.`);
	}
}

export async function run(say, { signal, every = 15_000, ...options } = {}) {
	while (!signal?.aborted) {
		const { servers } = load();
		const token = getToken();
		if (!token) throw new UserError('Logged out, stopping.');
		for (const s of servers) {
			if (signal?.aborted) return;
			await check(token, s, say, options);
		}
		await new Promise((done) => {
			const t = setTimeout(done, every);
			signal?.addEventListener('abort', () => (clearTimeout(t), done()), { once: true });
		});
	}
}
