const { ActivityType } = require('discord.js');
const { getPool } = require('./db.js');

// Keeps track of the games people play together in voice. Once a minute, it
// looks for games that two or more people in the same voice channel are
// playing. Games people play on their own are never saved. Hanging out in voice
// is saved the same way, as a session with no game.
const CHECK_MS = 60000;
const ZONE = 'America/New_York';
// A game picked back up within this time counts as the same session
const SAME_SESSION = '15 minutes';
// Shorter than this is more likely someone opening a game by accident
const MIN_MINUTES = 5;
const NO_GAME = '';

const PERIODS = {
	today: `date_trunc('day', now() AT TIME ZONE '${ZONE}')`,
	week: `(now() AT TIME ZONE '${ZONE}') - interval '7 days'`,
	month: `(now() AT TIME ZONE '${ZONE}') - interval '30 days'`,
	all: "timestamp '2000-01-01'",
};

let client;
let tablesReady;
let checking = false;

function ready() {
	tablesReady ??= getPool()
		.query(
			`CREATE TABLE IF NOT EXISTS group_sessions (
				id SERIAL PRIMARY KEY,
				game TEXT NOT NULL,
				channel_id TEXT NOT NULL,
				channel_name TEXT NOT NULL,
				minutes INTEGER NOT NULL DEFAULT 1,
				person_minutes INTEGER NOT NULL,
				most_people INTEGER NOT NULL,
				started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				ended_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
			CREATE TABLE IF NOT EXISTS group_session_people (
				session_id INTEGER NOT NULL REFERENCES group_sessions ON DELETE CASCADE,
				user_id TEXT NOT NULL,
				minutes INTEGER NOT NULL DEFAULT 1,
				joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				PRIMARY KEY (session_id, user_id)
			);
			CREATE TABLE IF NOT EXISTS voice_hours (
				day DATE NOT NULL,
				hour INTEGER NOT NULL,
				user_id TEXT NOT NULL,
				minutes INTEGER NOT NULL DEFAULT 1,
				PRIMARY KEY (day, hour, user_id)
			);
			CREATE TABLE IF NOT EXISTS stats_people (
				user_id TEXT PRIMARY KEY,
				name TEXT NOT NULL
			)`
		)
		.catch((error) => {
			tablesReady = undefined;
			throw error;
		});
	return tablesReady;
}

// Voice channels with at least two people, and the games they're sharing
function hangouts() {
	const channels = new Map();
	for (const guild of client.guilds.cache.values()) {
		for (const { channel, member } of guild.voiceStates.cache.values()) {
			if (!channel || !member || member.user.bot) continue;
			if (channel.id === guild.afkChannelId) continue;
			if (!channels.has(channel.id)) {
				channels.set(channel.id, { channel, members: [], games: new Map() });
			}
			channels.get(channel.id).members.push(member);
		}
	}
	const groups = [...channels.values()].filter((c) => c.members.length > 1);
	for (const { members, games } of groups) {
		for (const member of members) {
			const playing = (member.presence?.activities ?? [])
				.filter((activity) => activity.type === ActivityType.Playing)
				.map((activity) => activity.name);
			for (const game of new Set(playing)) {
				games.set(game, [...(games.get(game) ?? []), member]);
			}
		}
		for (const [game, players] of games) {
			if (players.length < 2) games.delete(game);
		}
	}
	return groups;
}

// Adds a minute to the session that's going on, or starts a new one
async function saveMinute(channel, game, members) {
	const db = getPool();
	const { rows } = await db.query(
		`UPDATE group_sessions SET
			minutes = minutes + 1,
			person_minutes = person_minutes + $3,
			most_people = greatest(most_people, $3),
			ended_at = now()
		WHERE id = (
			SELECT id FROM group_sessions
			WHERE channel_id = $1 AND game = $2
				AND ended_at > now() - interval '${SAME_SESSION}'
			ORDER BY ended_at DESC LIMIT 1
		)
		RETURNING id`,
		[channel.id, game, members.length]
	);
	const session =
		rows[0] ??
		(
			await db.query(
				`INSERT INTO group_sessions
					(channel_id, channel_name, game, person_minutes, most_people)
				VALUES ($1, $2, $3, $4, $4) RETURNING id`,
				[channel.id, channel.name, game, members.length]
			)
		).rows[0];
	await db.query(
		`INSERT INTO group_session_people (session_id, user_id)
		SELECT $1, unnest($2::text[])
		ON CONFLICT (session_id, user_id) DO UPDATE
		SET minutes = group_session_people.minutes + 1, last_seen_at = now()`,
		[session.id, members.map((member) => member.id)]
	);
}

// Saves one minute of whatever is going on right now
async function record() {
	const groups = hangouts();
	if (!groups.length) return;
	await ready();
	const everyone = groups.flatMap((group) => group.members);
	const ids = everyone.map((member) => member.id);
	await getPool().query(
		`INSERT INTO stats_people (user_id, name)
		SELECT * FROM unnest($1::text[], $2::text[])
		ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name`,
		[ids, everyone.map((member) => member.displayName)]
	);
	await getPool().query(
		`INSERT INTO voice_hours (day, hour, user_id)
		SELECT (now() AT TIME ZONE '${ZONE}')::date,
			extract(hour FROM now() AT TIME ZONE '${ZONE}')::int,
			unnest($1::text[])
		ON CONFLICT (day, hour, user_id)
		DO UPDATE SET minutes = voice_hours.minutes + 1`,
		[ids]
	);
	for (const { channel, members, games } of groups) {
		await saveMinute(channel, NO_GAME, members);
		for (const [game, players] of games) {
			await saveMinute(channel, game, players);
		}
	}
}

function start(bot) {
	client = bot;
	if (!process.env.DATABASE_URL) return;
	setInterval(async () => {
		if (checking) return;
		checking = true;
		try {
			await record();
		} catch (error) {
			console.error('Stats:', error.message);
		} finally {
			checking = false;
		}
	}, CHECK_MS).unref();
}

function duration(minutes) {
	const total = Number(minutes);
	const hours = Math.floor(total / 60);
	if (!hours) return `${total}m`;
	return total % 60 ? `${hours}h ${total % 60}m` : `${hours}h`;
}

const list = (rows, line) =>
	rows.length ? rows.map((row) => `- ${line(row)}`).join('\n') : '- nothing yet';

// Who is in voice right now and what they're playing together
function now() {
	const groups = hangouts();
	if (!groups.length) return 'Nobody is hanging out in voice right now.';
	return groups
		.map(({ channel, members, games }) => {
			const names = (people) => people.map((m) => m.displayName).join(', ');
			const playing = [...games].map(
				([game, players]) => `${game} (${names(players)})`
			);
			return `${channel.name}: ${names(members)}. Playing together: ${
				playing.join('; ') || 'nothing'
			}.`;
		})
		.join('\n');
}

// A text summary for a period, for everything or for a single game
async function summary(period, game = '') {
	await ready();
	const since = PERIODS[period];
	const local = (column) => `${column} AT TIME ZONE '${ZONE}'`;
	const day = (column) => `to_char(${local(column)}, 'Dy Mon FMDD YYYY')`;
	const query = async (sql, values) =>
		(await getPool().query(sql, values)).rows;
	const querySessions = (sql) =>
		query(
			`WITH recent AS (
				SELECT * FROM group_sessions
				WHERE minutes >= ${MIN_MINUTES} AND ${local('started_at')} >= ${since}
			), games AS (
				SELECT * FROM recent
				WHERE game <> '${NO_GAME}'
					AND ($1 = '' OR strpos(lower(game), lower($1)) > 0)
			), hangouts AS (
				SELECT * FROM recent WHERE game = '${NO_GAME}' AND $1 = $1
			) ${sql}`,
			[game]
		);
	const inVoice = (sql) =>
		query(
			`SELECT ${sql.replace('FROM voice', `FROM voice_hours v JOIN stats_people p USING (user_id) WHERE v.day >= (${since})::date`)}`
		);
	const totals = `sum(minutes) AS minutes, count(*) AS times,
		count(DISTINCT (${local('started_at')})::date) AS days,
		round(avg(minutes)) AS typical, max(minutes) AS longest,
		round(sum(person_minutes)::numeric / sum(minutes), 1) AS people,
		max(most_people) AS most`;
	const describe = (row) =>
		`${duration(row.minutes)} over ${row.times} session(s) on ${row.days} day(s), average session ${duration(row.typical)}, longest ${duration(row.longest)}, average ${Number(row.people)} people, most at once ${row.most}`;

	const [started] = await query(
		"SELECT to_char(min(day), 'Mon FMDD YYYY') AS day FROM voice_hours"
	);
	if (!started.day) {
		return 'Nothing recorded yet. Tracking has only just been turned on.';
	}
	const games = await querySessions(
		`SELECT game, ${totals}, ${day('min(started_at)')} AS first,
			${day('max(ended_at)')} AS last
		FROM games GROUP BY game ORDER BY sum(minutes) DESC LIMIT 15`
	);
	const players = await querySessions(
		`SELECT p.name, s.game, sum(g.minutes) AS minutes, count(*) AS times
		FROM games s
		JOIN group_session_people g ON g.session_id = s.id
		JOIN stats_people p USING (user_id)
		GROUP BY g.user_id, p.name, s.game
		ORDER BY sum(g.minutes) DESC LIMIT 40`
	);
	const pairs = await querySessions(
		`SELECT pa.name AS a, pb.name AS b, sum(least(a.minutes, b.minutes)) AS minutes
		FROM games s
		JOIN group_session_people a ON a.session_id = s.id
		JOIN group_session_people b ON b.session_id = s.id AND a.user_id < b.user_id
		JOIN stats_people pa ON pa.user_id = a.user_id
		JOIN stats_people pb ON pb.user_id = b.user_id
		GROUP BY a.user_id, b.user_id, pa.name, pb.name
		ORDER BY sum(least(a.minutes, b.minutes)) DESC LIMIT 10`
	);
	const latest = await querySessions(
		`SELECT s.game, s.minutes, s.channel_name AS channel,
			to_char(${local('s.started_at')}, 'Dy Mon FMDD YYYY FMHH12:MI AM') AS started,
			string_agg(p.name || ' ' || g.minutes || 'm', ', ' ORDER BY g.joined_at, p.name) AS people
		FROM games s
		JOIN group_session_people g ON g.session_id = s.id
		JOIN stats_people p USING (user_id)
		GROUP BY s.id, s.game, s.minutes, s.channel_name, s.started_at
		ORDER BY s.started_at DESC LIMIT 8`
	);
	const [hangout] = await querySessions(
		`SELECT ${totals} FROM hangouts HAVING count(*) > 0`
	);
	const voice = await inVoice(
		`p.name, sum(v.minutes) AS minutes, count(DISTINCT v.day) AS days,
			to_char(max(v.day), 'Dy Mon FMDD YYYY') AS last
		FROM voice GROUP BY v.user_id, p.name ORDER BY sum(v.minutes) DESC LIMIT 25`
	);
	const weekdays = await inVoice(
		`to_char(v.day, 'FMDay') AS label, sum(v.minutes) AS minutes
		FROM voice GROUP BY 1 ORDER BY sum(v.minutes) DESC`
	);
	const hours = await inVoice(
		`to_char(make_time(v.hour, 0, 0), 'FMHH12 AM') AS label, sum(v.minutes) AS minutes
		FROM voice GROUP BY v.hour ORDER BY sum(v.minutes) DESC LIMIT 6`
	);
	const ranked = (rows) =>
		rows.map((row) => `${row.label} ${duration(row.minutes)}`).join(', ') ||
		'nothing yet';

	return [
		`Tracking began ${started.day}; nothing before that is known. Period: ${period}. Times are US Eastern. Games and sessions under ${MIN_MINUTES} minutes are left out.`,
		`Games played together in voice${game ? ` matching "${game}"` : ''}:`,
		list(
			games,
			(g) => `${g.game}: ${describe(g)}, first played ${g.first}, last ${g.last}`
		),
		'Time in those games, by person:',
		list(
			players,
			(p) => `${p.name}, ${p.game}: ${duration(p.minutes)} in ${p.times} session(s)`
		),
		'Who plays together most (approximate):',
		list(pairs, (p) => `${p.a} and ${p.b}: ${duration(p.minutes)}`),
		'Latest game sessions, people in the order they joined:',
		list(
			latest,
			(s) => `${s.started}, ${s.game} in ${s.channel}, ${duration(s.minutes)}: ${s.people}`
		),
		`Hanging out in voice, any activity: ${hangout ? describe(hangout) : 'nothing yet'}`,
		'Time in voice with other people:',
		list(
			voice,
			(v) => `${v.name}: ${duration(v.minutes)} on ${v.days} day(s), last ${v.last}`
		),
		`Busiest days, everyone's time added up: ${ranked(weekdays)}`,
		`Busiest hours, everyone's time added up: ${ranked(hours)}`,
	].join('\n');
}

module.exports = { PERIODS: Object.keys(PERIODS), now, record, start, summary };
