const fs = require('fs');
const os = require('os');
const path = require('path');
const { getPool } = require('./db.js');

const CLIP_DIR = path.join(__dirname, '..', 'audio_clips');
const DEFAULT_CLIP = 'tadaah';

// A clip id is either the file name of a built-in clip without .mp3,
// or "upload:<number>" for one stored in the database.
const builtIn = new Map(
	fs
		.readdirSync(CLIP_DIR)
		.filter((file) => file.endsWith('.mp3'))
		.map((file) => file.slice(0, -'.mp3'.length))
		.sort()
		.map((name) => [name, { id: name, name }])
);
const uploads = new Map();

let cacheDir;

const normalize = (text) => text.toLowerCase().replaceAll('_', ' ').trim();

function remember(row) {
	const clip = {
		id: `upload:${row.id}`,
		name: row.name,
		uploadedBy: row.uploaded_by,
		uploaderName: row.uploader_name,
	};
	uploads.set(clip.id, clip);
	return clip;
}

async function loadUploads() {
	const db = getPool();
	await db.query(`
		CREATE TABLE IF NOT EXISTS clips (
			id SERIAL PRIMARY KEY,
			name TEXT NOT NULL,
			audio BYTEA NOT NULL,
			uploaded_by TEXT NOT NULL,
			uploader_name TEXT NOT NULL,
			uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
		)`);
	const { rows } = await db.query(
		'SELECT id, name, uploaded_by, uploader_name FROM clips'
	);
	rows.forEach(remember);
	console.log(`Loaded ${rows.length} uploaded clips from the database.`);
}

const getClip = (id) => builtIn.get(id) ?? uploads.get(id);

// Uploads this person may delete: their own, or everyone's for admins
const deletableBy = (userId, isAdmin) =>
	[...uploads.values()].filter((c) => isAdmin || c.uploadedBy === userId);

// Everyone can use every clip. Your own uploads are listed first.
const clipsFor = (userId) => {
	const all = [...uploads.values()];
	return [
		...all.filter((clip) => clip.uploadedBy === userId),
		...all.filter((clip) => clip.uploadedBy !== userId),
		...builtIn.values(),
	];
};

// Accepts a suggestion picked from the list, or a name typed in full
const findClip = (clips, text) =>
	clips.find((clip) => clip.id === text) ??
	clips.find((clip) => normalize(clip.name) === normalize(text));

const searchClips = (clips, text) =>
	clips.filter((clip) => normalize(clip.name).includes(normalize(text)));

async function addUpload(name, audio, user) {
	const { rows } = await getPool().query(
		`INSERT INTO clips (name, audio, uploaded_by, uploader_name)
		VALUES ($1, $2, $3, $4)
		RETURNING id, name, uploaded_by, uploader_name`,
		[name, audio, user.id, user.username]
	);
	return remember(rows[0]);
}

// Anyone using the clip as their intro goes back to the default one
async function deleteUpload(id) {
	await getPool().query(
		`WITH deleted AS (DELETE FROM clips WHERE id = $1)
		UPDATE intros SET clip = $2, updated_at = now() WHERE clip = $3`,
		[Number(id.slice('upload:'.length)), DEFAULT_CLIP, id]
	);
	uploads.delete(id);
}

const builtInPath = (name) => path.join(CLIP_DIR, `${name}.mp3`);

// Returns a file to play. Uploads are fetched once, then kept on disk until
// the bot restarts.
async function clipPath(id) {
	if (builtIn.has(id)) return builtInPath(id);
	try {
		cacheDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'yoda-clips-'));
		const number = Number(id.slice('upload:'.length));
		const file = path.join(cacheDir, `${number}.ogg`);
		if (!fs.existsSync(file)) {
			const { rows } = await getPool().query(
				'SELECT audio FROM clips WHERE id = $1',
				[number]
			);
			if (!rows.length) throw new Error(`${id} no longer exists`);
			fs.writeFileSync(file, rows[0].audio);
		}
		return file;
	} catch (error) {
		console.error('Could not load clip, playing the default:', error.message);
		return builtInPath(DEFAULT_CLIP);
	}
}

module.exports = {
	DEFAULT_CLIP,
	addUpload,
	clipPath,
	clipsFor,
	deletableBy,
	deleteUpload,
	findClip,
	getClip,
	loadUploads,
	searchClips,
};
