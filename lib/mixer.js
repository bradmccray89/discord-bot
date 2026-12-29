const { Readable } = require('stream');
const { OpusEncoder } = require('@discordjs/opus');

const RATE = 48000;
const CHANNELS = 2;
const FRAME_SAMPLES = (RATE / 50) * CHANNELS; // Discord plays 20 ms at a time
const MAX_SOUNDS = 25; // Keeps a click-happy channel from overloading the bot
const KNEE = 0.7;

// Leaves normal levels alone and smoothly squeezes loud peaks, so many sounds
// at once get dense rather than crackling
function limit(sample) {
	const level = Math.abs(sample) / 32768;
	if (level <= KNEE) return sample;
	const squeezed = KNEE + (1 - KNEE) * Math.tanh((level - KNEE) / (1 - KNEE));
	return Math.sign(sample) * squeezed * 32767;
}

// A stream of Opus packets that blends every sound added to it, and ends when
// the last one finishes. It mixes each packet only when it is needed, so a new
// sound is heard almost immediately.
module.exports = class Mixer extends Readable {
	constructor() {
		super({ objectMode: true, highWaterMark: 1 });
		this.encoder = new OpusEncoder(RATE, CHANNELS);
		this.sounds = [];
		this.finished = false;
	}

	// pcm is an Int16Array of 48 kHz stereo audio
	add(pcm) {
		if (this.sounds.length >= MAX_SOUNDS) this.sounds.shift();
		this.sounds.push({ pcm, position: 0 });
	}

	clear() {
		this.sounds = [];
	}

	_read() {
		if (!this.sounds.length) {
			this.finished = true;
			this.push(null);
			return;
		}
		const frame = new Int16Array(FRAME_SAMPLES);
		for (let i = 0; i < FRAME_SAMPLES; i++) {
			let sum = 0;
			for (const { pcm, position } of this.sounds) {
				sum += pcm[position + i] ?? 0;
			}
			frame[i] = limit(sum);
		}
		for (const sound of this.sounds) sound.position += FRAME_SAMPLES;
		this.sounds = this.sounds.filter((s) => s.position < s.pcm.length);
		this.push(this.encoder.encode(Buffer.from(frame.buffer)));
	}
};
