import { timeOf } from './api.js';

const split = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const graphemes = (text) => Array.from(split.segment(text), (s) => s.segment);

export const clean = (text) =>
	String(text ?? '')
		.replace(/\r\n?/g, '\n')
		.replace(/\t/g, '    ')
		.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
export const oneLine = (text) => clean(text).replace(/\s*\n\s*/g, ' ');

const WIDE = /^[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const widthOf = (g) =>
	/^[\p{M}\p{Cf}]+$/u.test(g) ? 0 : WIDE.test(g) || /\p{Emoji_Presentation}|\ufe0f/u.test(g) ? 2 : 1;
export const width = (text) => (/^[ -~]*$/.test(text) ? text.length : graphemes(text).reduce((n, g) => n + widthOf(g), 0));

export function wrap(text, max) {
	const out = [];
	for (const line of text.split('\n')) {
		let now = '';
		let used = 0;
		for (const word of line.split(/(?<= )/)) {
			const w = width(word);
			if (used + width(word.trimEnd()) > max && used) {
				out.push(now.trimEnd());
				[now, used] = ['', 0];
			}
			if (w <= max) {
				now += word;
				used += w;
				continue;
			}
			for (const g of graphemes(word)) {
				if (used + widthOf(g) > max) {
					out.push(now);
					[now, used] = ['', 0];
				}
				now += g;
				used += widthOf(g);
			}
		}
		out.push(now);
	}
	return out;
}

const STYLES = { dim: '90', bold: '1', name: '1;36', mine: '1;32', link: '4;34', warn: '33', bad: '31', pick: '7', unread: '1;33' };

export function paint(line, max) {
	let used = 0;
	let out = '';
	for (const [style, text, raw] of line) {
		if (raw) {
			if (used + raw <= max) {
				out += text;
				used += raw;
			}
			continue;
		}
		let part = '';
		if (used + width(text) <= max) {
			part = text;
			used += width(text);
		} else
			for (const g of graphemes(text)) {
				if (used + widthOf(g) > max) break;
				part += g;
				used += widthOf(g);
			}
		const code = STYLES[style] ?? style;
		out += code ? `\x1b[${code}m${part}\x1b[0m` : part;
	}
	return out + ' '.repeat(Math.max(0, max - used));
}

export const nameOf = (u) => oneLine(u?.global_name || u?.username || 'Someone');
const SYSTEM = { 1: 'added someone to the group', 2: 'left the group', 3: 'started a call', 6: 'pinned a message', 7: 'joined the server', 8: 'boosted the server', 18: 'started a thread' };

export function content(m, channels = new Map()) {
	if (SYSTEM[m.type]) return SYSTEM[m.type];
	return clean(m.content)
		.replace(/<@!?(\d+)>/g, (_, id) => `@${nameOf(m.mentions?.find((u) => u.id === id) ?? { username: 'someone' })}`)
		.replace(/<@&\d+>/g, '@role')
		.replace(/<#(\d+)>/g, (_, id) => `#${oneLine(channels.get(id) ?? 'channel')}`)
		.replace(/<a?(:\w+:)\d+>/g, '$1');
}

const tenor = (url) => (/^https:\/\/media\.tenor\.com\/[\w-]+AAAA\w\/[^/?]+\.\w+$/.test(url ?? '') ? url.replace(/AAAA\w\/([^/]+)\.\w+$/, 'AAAAM/$1.gif') : '');

export function media(m) {
	const files = (m.attachments ?? []).map((a) => {
		const type = (a.content_type ?? '').split('/')[0];
		const gif = a.content_type === 'image/gif';
		const seen = type === 'image' || type === 'video';
		return { kind: gif ? 'GIF' : type || 'file', label: oneLine(a.filename), url: a.url, image: seen ? a.proxy_url : '', moving: gif ? a.proxy_url : '', w: a.width, h: a.height };
	});
	const embeds = (m.embeds ?? []).map((e) => {
		const pic = e.image ?? e.thumbnail;
		const gif = e.type === 'gifv' || /\.gif(\?|$)/i.test(pic?.url ?? '');
		return {
			kind: gif ? 'GIF' : e.video ? 'video' : e.type === 'image' || e.image ? 'image' : 'link',
			label: oneLine(e.title || e.description || e.provider?.name || e.url).slice(0, 200),
			url: e.url || pic?.url || '',
			image: pic?.proxy_url ?? '',
			moving: e.type === 'gifv' ? tenor(pic?.url) : gif ? pic.proxy_url : '',
			w: pic?.width,
			h: pic?.height
		};
	});
	const links = embeds.length ? [] : (clean(m.content).match(/https?:\/\/[^\s<>]+/g) ?? []).map((url) => ({ kind: 'link', label: '', url, image: '' }));
	return [...files, ...embeds, ...links];
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function messageLines(m, { before, max, me, channels, place = () => null }) {
	if (m.type === 21 && m.referenced_message) m = { ...m.referenced_message, id: m.id };
	const at = timeOf(m.id);
	const lines = [];
	const add = (...line) => lines.push({ line });
	const day = (ms) => new Date(ms).toDateString();
	if (!before || day(timeOf(before.id)) !== day(at)) add(['dim', `--- ${new Date(at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })} ---`]);
	const r = m.referenced_message;
	const same = !lines.length && !r && before?.author.id === m.author.id && at - timeOf(before.id) < 7 * 60_000;
	if (!same) lines.push({ line: [[m.author.id === me ? 'mine' : 'name', nameOf(m.author)], ['dim', `  ${clock(at)}`]], user: m.author.id });
	if (r) add(['dim', `  > ${nameOf(r.author)}: ${oneLine(content(r, channels)) || 'file'}`]);
	const all = media(m);
	const text = content(m, channels);
	const only = all.length === 1 && all[0].image && text.trim() === all[0].url;
	if (text && !only) for (const l of wrap(text, max - 2)) lines.push({ line: [['', `  ${l}`]], media: all.find((x) => x.kind === 'link' && !x.label) });
	if (m.edited_timestamp) add(['dim', '  (edited)']);
	for (const x of all) {
		if (x.label) lines.push({ line: [['', '  '], ['link', `[${x.kind}] ${x.label}`]], media: x });
		const pic = x.image && place(x);
		if (pic) for (let row = 0; row < pic.rows; row++) lines.push({ line: [], media: x, pic, row });
	}
	for (const s of m.sticker_items ?? []) add(['dim', `  [sticker] ${oneLine(s.name)}`]);
	if (m.thread) lines.push({ line: [['', '  '], ['link', `[thread] ${oneLine(m.thread.name)}`], ['dim', `  ${m.thread.message_count ?? 0} messages`]], thread: m.thread });
	if (m.reactions?.length) add(['dim', `  ${m.reactions.map((x) => `${oneLine(x.emoji.name)} ${x.count}`).join('  ')}`]);
	return lines;
}
