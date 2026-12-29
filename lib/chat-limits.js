const { getPool } = require('./db.js');

// How many replies people get from Yoda each day. Change these with config
// vars. Each one is a number, or "unlimited".
//   CHAT_FREE_REPLIES     each person
//   CHAT_BOOSTER_REPLIES  each person who boosts the server
//   CHAT_DAILY_LIMIT      everyone put together, to keep the bill under control
//   CHAT_UNLIMITED        user ids with no personal limit, separated by commas
const limits = {
	free: read('CHAT_FREE_REPLIES', 10),
	booster: read('CHAT_BOOSTER_REPLIES', Infinity),
	shared: read('CHAT_DAILY_LIMIT', 2000),
};
const unlimited = new Set(
	(process.env.CHAT_UNLIMITED ?? '').split(',').map((id) => id.trim())
);
const TODAY = "(now() AT TIME ZONE 'America/New_York')::date";
const SHARED = 'everyone';

let tableReady;

function read(name, fallback) {
	const value = (process.env[name] ?? '').trim().toLowerCase();
	if (value === 'unlimited') return Infinity;
	if (/^\d+$/.test(value)) return Number(value);
	if (value) console.warn(`${name} should be a number or "unlimited".`);
	return fallback;
}

// Kept in the database, so restarts don't reset the limits
function ready() {
	tableReady ??= getPool()
		.query(
			`CREATE TABLE IF NOT EXISTS chat_replies (
				day DATE NOT NULL,
				user_id TEXT NOT NULL,
				replies INTEGER NOT NULL,
				PRIMARY KEY (day, user_id)
			)`
		)
		.catch((error) => {
			tableReady = undefined;
			throw error;
		});
	return tableReady;
}

// Counts one reply and returns today's total, or null if the limit is reached
async function count(userId, limit) {
	if (limit < 1) return null;
	const { rows } = await getPool().query(
		`INSERT INTO chat_replies (day, user_id, replies) VALUES (${TODAY}, $1, 1)
		ON CONFLICT (day, user_id) DO UPDATE SET replies = chat_replies.replies + 1
		WHERE $2::int IS NULL OR chat_replies.replies < $2::int
		RETURNING replies`,
		[userId, limit === Infinity ? null : limit]
	);
	return rows[0]?.replies ?? null;
}

const uncount = (userId) =>
	getPool().query(
		`UPDATE chat_replies SET replies = replies - 1
		WHERE day = ${TODAY} AND user_id = $1 AND replies > 0`,
		[userId]
	);

const amount = (limit) => (limit === Infinity ? 'unlimited' : String(limit));
const boostingHelps = limits.booster > limits.free;
const boostHint = boostingHelps
	? ` Server boosters get ${amount(limits.booster)}.`
	: '';

function outOfReplies(isBooster) {
	const limit = isBooster ? limits.booster : limits.free;
	const hint = isBooster ? '' : boostHint;
	const used =
		limit === 0
			? 'Speak with just anyone, I do not.'
			: 'Enough of me for one day, you have had. Tomorrow, return.';
	return `${used}\n-# ${amount(limit)} replies a day, reset at midnight Eastern.${hint}`;
}

// Uses up one reply. Returns a refusal if there are none left, and a note to
// show under the reply if this was the last one.
async function takeReply(sender) {
	await ready();
	let note = '';
	if (unlimited.has(sender.id)) {
		await count(sender.id, Infinity);
	} else {
		let used = await count(sender.id, limits.free);
		let limit = limits.free;
		if (boostingHelps && (used === null || used === limit)) {
			// Only looked up when it matters
			const isBooster = await sender.isBooster();
			if (isBooster) limit = limits.booster;
			if (isBooster && used === null) used = await count(sender.id, limit);
			if (used === null) return { refusal: outOfReplies(isBooster) };
		}
		if (used === null) return { refusal: outOfReplies(false) };
		if (used === limit) {
			const hint = limit === limits.free ? boostHint : '';
			note = `That was your last reply until midnight Eastern.${hint}`;
		}
	}
	if ((await count(SHARED, limits.shared)) === null) {
		await uncount(sender.id);
		return {
			refusal:
				'Tired, I am. Enough talking for one day, there has been. Tomorrow, try again.',
		};
	}
	return { note };
}

// Gives a reply back when something went wrong. It still counts towards the
// shared limit, since it may have cost money.
const returnReply = (sender) =>
	uncount(sender.id).catch((error) =>
		console.error('Chat limits:', error.message)
	);

// So Yoda gets it right when people ask
const description = `Each person gets ${amount(limits.free)} replies from you a day, and people who boost the server get ${amount(limits.booster)}. It resets at midnight Eastern.`;

module.exports = { description, returnReply, takeReply };
