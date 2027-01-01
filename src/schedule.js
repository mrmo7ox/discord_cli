import { randomInt } from 'node:crypto';
import { UserError } from './api.js';

const MIN = 60_000;
export const COOLDOWN = 120;
const LONGEST = 1440;

function minutes(text) {
	const m = /^(?:(\d{1,2}):([0-5]\d)|(\d{1,4}))$/.exec(text.trim());
	return m ? (m[3] ? Number(m[3]) : Number(m[1]) * 60 + Number(m[2])) : NaN;
}

export function parseWait(text) {
	const parts = String(text).split('-').map(minutes);
	const [waitMin, waitMax = waitMin] = parts;
	if (parts.length > 2 || parts.some(Number.isNaN)) throw new UserError('Write the wait like 120, 2:00 or 2:00-2:30.');
	if (waitMin < COOLDOWN) throw new UserError('DISBOARD allows one bump every 120 minutes, so the wait must be at least 120.');
	if (waitMax > LONGEST) throw new UserError('The longest wait is 1440 minutes (24 hours).');
	if (waitMax < waitMin) throw new UserError('Write the shorter wait first.');
	return { waitMin, waitMax };
}

export function parseHours(text) {
	if (/^all$/i.test(String(text).trim())) return { from: 0, to: 24 };
	const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(text).replaceAll(' ', ''));
	const [from, to] = m ? [Number(m[1]), Number(m[2])] : [];
	if (!m || from > 23 || to < 1 || to > 24 || from === to) throw new UserError('Write the hours like 9-24, or all.');
	return { from, to };
}

export const pickWait = (s) => (s.waitMax > s.waitMin ? randomInt(s.waitMin * MIN, s.waitMax * MIN + 1) : s.waitMin * MIN);

export const awake = (s, hour = new Date().getHours()) =>
	s.from < s.to ? hour >= s.from && hour < s.to : hour >= s.from || hour < s.to;

const clock = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
export const describe = (s) =>
	`every ${s.waitMax > s.waitMin ? `${clock(s.waitMin)} to ${clock(s.waitMax)} (random)` : clock(s.waitMin)}, ` +
	(s.from === 0 && s.to === 24 ? 'all day' : `from ${s.from}:00 to ${s.to}:00`);
