const { Pool } = require('pg');
const defaults = require('./default-intros.js');
const { isClip } = require('./clips.js');

const DEFAULT_CLIP = 'tadaah';
const RETRY_MS = 60000;

// Intros are played from memory, so they keep working if the database is down.
const intros = new Map(
	Object.entries(defaults).map(([id, { clip }]) => [id, clip])
);

let pool;
let loading;

function getPool() {
	if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
	if (!pool) {
		const { hostname } = new URL(process.env.DATABASE_URL);
		const local = ['localhost', '127.0.0.1'].includes(hostname);
		pool = new Pool({
			connectionString: process.env.DATABASE_URL,
			// Heroku Postgres requires SSL but uses self-signed certificates
			ssl: local ? false : { rejectUnauthorized: false },
			max: 2,
			connectionTimeoutMillis: 5000,
			query_timeout: 5000,
		});
		// Without this, a dropped idle connection would crash the bot
		pool.on('error', (error) => console.error('Database:', error.message));
	}
	return pool;
}

async function load() {
	const db = getPool();
	await db.query(`
		CREATE TABLE IF NOT EXISTS intros (
			user_id TEXT PRIMARY KEY,
			clip TEXT,
			updated_by TEXT,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
		)`);
	const entries = Object.entries(defaults);
	await db.query(
		`INSERT INTO intros (user_id, clip)
		SELECT * FROM unnest($1::text[], $2::text[])
		ON CONFLICT (user_id) DO NOTHING`,
		[entries.map(([id]) => id), entries.map(([, { clip }]) => clip)]
	);
	const { rows } = await db.query('SELECT user_id, clip FROM intros');
	for (const row of rows) intros.set(row.user_id, row.clip);
	console.log(`Loaded ${rows.length} intros from the database.`);
}

// Loads once; a failed load is retried on the next call
function ready() {
	loading ??= load().catch((error) => {
		loading = undefined;
		throw error;
	});
	return loading;
}

async function start() {
	if (!process.env.DATABASE_URL) {
		console.warn('DATABASE_URL is not set, so /intro changes cannot be saved.');
		return;
	}
	try {
		await ready();
	} catch (error) {
		console.error('Could not load intros, will retry:', error.message);
		setTimeout(start, RETRY_MS).unref();
	}
}

// Returns a clip name, or null if the user has turned their intro off
function getIntro(userId) {
	if (!intros.has(userId)) return DEFAULT_CLIP;
	const clip = intros.get(userId);
	return clip === null || isClip(clip) ? clip : DEFAULT_CLIP;
}

async function setIntro(userId, clip, updatedBy) {
	await ready();
	await getPool().query(
		`INSERT INTO intros (user_id, clip, updated_by) VALUES ($1, $2, $3)
		ON CONFLICT (user_id) DO UPDATE
		SET clip = EXCLUDED.clip, updated_by = EXCLUDED.updated_by, updated_at = now()`,
		[userId, clip, updatedBy]
	);
	intros.set(userId, clip);
}

module.exports = { start, getIntro, setIntro };
