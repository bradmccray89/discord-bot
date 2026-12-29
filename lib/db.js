const { Pool } = require('pg');

let pool;

module.exports = {
	getPool() {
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
	},
};
