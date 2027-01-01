#!/usr/bin/env node
import { isSea } from 'node:sea';
import { main } from '../src/cli.js';

const args = process.argv.slice(2);

main(args).then(() => setTimeout(() => process.exit(), 500).unref(), (e) => {
	console.error(e.name === 'UserError' ? e.message : e);
	process.exitCode = 1;
	if (!isSea() || args.length || !process.stdin.isTTY) return;
	console.log('\nPress Enter to close.');
	process.stdin.resume().once('data', () => process.stdin.pause());
});
