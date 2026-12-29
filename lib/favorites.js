const { getPool } = require('./db.js');

const favorites = new Map();
let loading;

async function load() {
	await getPool().query(`
		CREATE TABLE IF NOT EXISTS favorites (
			user_id TEXT NOT NULL,
			clip TEXT NOT NULL,
			PRIMARY KEY (user_id, clip)
		)`);
	const { rows } = await getPool().query('SELECT user_id, clip FROM favorites');
	for (const row of rows) getFavorites(row.user_id).add(row.clip);
}

function getFavorites(userId) {
	if (!favorites.has(userId)) favorites.set(userId, new Set());
	return favorites.get(userId);
}

module.exports = {
	getFavorites,

	// Loads once; a failed load is retried on the next call
	ready() {
		loading ??= load().catch((error) => {
			loading = undefined;
			throw error;
		});
		return loading;
	},

	async toggleFavorite(userId, clip) {
		const mine = getFavorites(userId);
		if (mine.has(clip)) {
			await getPool().query(
				'DELETE FROM favorites WHERE user_id = $1 AND clip = $2',
				[userId, clip]
			);
			mine.delete(clip);
		} else {
			await getPool().query(
				'INSERT INTO favorites (user_id, clip) VALUES ($1, $2) ON CONFLICT DO NOTHING',
				[userId, clip]
			);
			mine.add(clip);
		}
	},
};
