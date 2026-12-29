const { spawn } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const ffmpeg = require('ffmpeg-static');
const UserError = require('./user-error.js');

const MAX_SECONDS = 7;
const MAX_MB = 10;
// mp3 and similar formats pad the end of a file with a little silence
const PADDING_SECONDS = 0.1;
const PCM = ['-f', 's16le', '-ar', '48000', '-ac', '2'];
const PCM_BYTES_PER_SECOND = 48000 * 2 * 2;
// Real audio and video files only. Playlist formats could make ffmpeg open
// other files or web addresses.
const FORMATS = 'mp3,wav,ogg,flac,aac,aiff,asf,mov,mp4,m4a,matroska,webm';

function runFfmpeg(args, input) {
	return new Promise((resolve, reject) => {
		const child = spawn(ffmpeg, ['-v', 'error', '-nostdin', ...args], {
			timeout: 20000,
			killSignal: 'SIGKILL',
		});
		const output = [];
		let errors = '';
		child.stdout.on('data', (chunk) => output.push(chunk));
		child.stderr.on('data', (chunk) => (errors += chunk));
		child.stdin.on('error', () => {}); // ffmpeg may exit before reading it all
		child.on('error', reject);
		child.on('close', (code) =>
			code === 0
				? resolve(Buffer.concat(output))
				: reject(new Error(`ffmpeg failed: ${errors.slice(0, 300)}`))
		);
		child.stdin.end(input);
	});
}

async function download({ url, size }) {
	const tooBig = `That file is too big. The limit is ${MAX_MB} MB.`;
	if (size > MAX_MB * 1024 * 1024) throw new UserError(tooBig);
	const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
	if (!response.ok) throw new Error(`Download failed: ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

// Checks the length by decoding the sound, since file headers can be wrong.
// Returns Ogg Opus audio at an even volume.
async function convertUpload(attachment) {
	const file = await download(attachment);
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoda-upload-'));
	let pcm;
	try {
		const source = path.join(dir, 'source');
		await fs.writeFile(source, file);
		pcm = await runFfmpeg([
			...['-protocol_whitelist', 'file', '-format_whitelist', FORMATS],
			...['-i', source, '-map', '0:a:0', '-t', String(MAX_SECONDS + 1)],
			...[...PCM, 'pipe:1'],
		]);
	} catch (error) {
		console.error('Rejected upload:', error.message);
		throw new UserError("I couldn't find any sound in that file.");
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}

	const seconds = pcm.length / PCM_BYTES_PER_SECOND;
	if (seconds === 0) {
		throw new UserError("I couldn't find any sound in that file.");
	}
	if (seconds > MAX_SECONDS + PADDING_SECONDS) {
		throw new UserError(
			`That clip is too long. The limit is ${MAX_SECONDS} seconds.`
		);
	}
	return runFfmpeg(
		[
			...[...PCM, '-i', 'pipe:0', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'],
			...['-ar', '48000', '-c:a', 'libopus', '-b:a', '128k'],
			...['-f', 'ogg', 'pipe:1'],
		],
		pcm
	);
}

// Returns a whole file as an Int16Array of 48 kHz stereo audio
async function decodeFile(file) {
	const pcm = await runFfmpeg(['-i', file, '-map', '0:a:0', ...PCM, 'pipe:1']);
	const samples = new Int16Array(Math.floor(pcm.length / 2));
	pcm.copy(Buffer.from(samples.buffer));
	return samples;
}

module.exports = { convertUpload, decodeFile, MAX_SECONDS };
