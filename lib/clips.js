const fs = require('fs');
const path = require('path');

const CLIP_DIR = path.join(__dirname, '..', 'audio_clips');

// Clips are referred to by file name without the .mp3 extension
const clips = fs
	.readdirSync(CLIP_DIR)
	.filter((file) => file.endsWith('.mp3'))
	.map((file) => file.slice(0, -'.mp3'.length))
	.sort();

module.exports = {
	clips,
	isClip: (name) => clips.includes(name),
	clipPath: (name) => path.join(CLIP_DIR, `${name}.mp3`),
	searchClips(text) {
		const query = text.toLowerCase().replace(/\s+/g, '_');
		return clips.filter((name) => name.toLowerCase().includes(query));
	},
};
