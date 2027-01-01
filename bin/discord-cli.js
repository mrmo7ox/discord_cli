#!/usr/bin/env node
import { isSea } from 'node:sea';
import { main } from '../src/cli.js';
import { used } from '../src/native.js';

const args = process.argv.slice(2);
const leave = () => {
	const timer = setTimeout(() => process.exit(), 500);
	if (!used()) timer.unref();
};

main(args).then(leave, (e) => {
	console.error(e.name === 'UserError' ? e.message : e);
	process.exitCode = 1;
	if (!isSea() || args.length || !process.stdin.isTTY) return leave();
	console.log('\nPress Enter to close.');
	process.stdin.resume().once('data', leave);
});
