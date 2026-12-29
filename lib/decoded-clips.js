const { decodeFile } = require('./audio.js');
const { clipPath } = require('./clips.js');

// Recently played clips are kept decoded so they start instantly
const MAX_BYTES = 64 * 1024 * 1024;
const cache = new Map();
let bytes = 0;

module.exports = async function decodedClip(id) {
	let pcm = cache.get(id);
	if (pcm) {
		cache.delete(id); // Added again below as the most recently used
		bytes -= pcm.byteLength;
	} else {
		pcm = await decodeFile(await clipPath(id));
		if (cache.has(id)) return pcm; // Someone else decoded it meanwhile
	}
	cache.set(id, pcm);
	bytes += pcm.byteLength;
	for (const [oldest, { byteLength }] of cache) {
		if (bytes <= MAX_BYTES) break;
		cache.delete(oldest);
		bytes -= byteLength;
	}
	return pcm;
};
