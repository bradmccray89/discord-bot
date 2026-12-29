const { default: Anthropic } = require('@anthropic-ai/sdk');
const { getPool } = require('./db.js');
const tools = require('./chat-tools.js');
const systemPrompt = require('./yoda-prompt.js');

const MODEL = process.env.CHAT_MODEL || 'claude-haiku-5-5';
const directNote =
	'\n\nThis conversation is a private direct message, so only one person is talking to you and you see everything they send here.';
const MAX_HISTORY = 20; // messages, counting both sides
const MAX_REPLY = 2000; // Discord's limit
const MAX_STEPS = 5; // Claude calls per reply, when it uses tools
const FORGET_MS = 60 * 60 * 1000;
const DAILY_LIMIT = Number(process.env.CHAT_DAILY_LIMIT) || 500;

// Recent conversation in each channel, kept in memory only
const conversations = new Map();

let client;
let tableReady;

// Counts replies in the database, so restarts don't reset the limit
async function countReply() {
	tableReady ??= getPool()
		.query(
			`CREATE TABLE IF NOT EXISTS chat_usage (
				day DATE PRIMARY KEY,
				replies INTEGER NOT NULL
			)`
		)
		.catch((error) => {
			tableReady = undefined;
			throw error;
		});
	await tableReady;
	const { rows } = await getPool().query(
		`INSERT INTO chat_usage (day, replies)
		VALUES ((now() AT TIME ZONE 'America/New_York')::date, 1)
		ON CONFLICT (day) DO UPDATE SET replies = chat_usage.replies + 1
		RETURNING replies`
	);
	return rows[0].replies;
}

function conversationIn(channelId) {
	const now = Date.now();
	for (const [id, { lastUsed }] of conversations) {
		if (now - lastUsed > FORGET_MS) conversations.delete(id);
	}
	if (!conversations.has(channelId)) {
		conversations.set(channelId, { messages: [], queue: Promise.resolve() });
	}
	const conversation = conversations.get(channelId);
	conversation.lastUsed = now;
	return conversation;
}

// Claude tends to open with the person's name, which gets old fast
function withoutName(reply, name) {
	if (!reply.toLowerCase().startsWith(`${name.toLowerCase()}, `)) return reply;
	const rest = reply.slice(name.length + 2);
	return rest.charAt(0).toUpperCase() + rest.slice(1);
}

// Small print is only for confirming changes, so Claude doesn't get to write it
const withoutNotes = (text) => text.replace(/^-# .*$/gm, '').trim();

// Asks Claude for a reply, running any tools it uses along the way
async function ask(system, context, sender, changes) {
	client ??= new Anthropic({ timeout: 20000, maxRetries: 2 });
	const messages = [...context];
	for (let step = 1; ; step++) {
		const response = await client.messages.create({
			model: MODEL,
			max_tokens: 2000, // Includes thinking, not just the reply
			output_config: { effort: 'medium' },
			system,
			tools: tools.definitions,
			tool_choice: { type: step < MAX_STEPS ? 'auto' : 'none' },
			messages,
		});
		if (response.stop_reason === 'refusal') return '';
		if (response.stop_reason !== 'tool_use') {
			return withoutNotes(
				response.content
					.filter((block) => block.type === 'text')
					.map((block) => block.text)
					.join('')
			);
		}
		const results = [];
		for (const { type, id, name, input } of response.content) {
			if (type !== 'tool_use') continue;
			results.push({
				type: 'tool_result',
				tool_use_id: id,
				content: await tools.run(name, input, sender, changes),
			});
		}
		messages.push(
			{ role: 'assistant', content: response.content },
			{ role: 'user', content: results }
		);
	}
}

async function answer(conversation, { text, isDirect, repliedTo, sender }) {
	const { name } = sender;
	if ((await countReply()) > DAILY_LIMIT) {
		return 'Tired, I am. Enough talking for one day, there has been. Tomorrow, try again.';
	}

	const { messages } = conversation;
	const added = [];
	// Someone replied to something Yoda said before this conversation
	const quoted = withoutNotes(repliedTo);
	if (quoted && !messages.some((m) => m.content === quoted)) {
		added.push({ role: 'assistant', content: quoted });
	}
	added.push({ role: 'user', content: `${name}: ${text}` });

	const history = [...messages, ...added].slice(-MAX_HISTORY);
	// The first message has to come from a person
	const context =
		history[0].role === 'user'
			? history
			: [{ role: 'user', content: '(earlier messages not shown)' }, ...history];

	const system = isDirect ? systemPrompt + directNote : systemPrompt;
	const changes = [];
	let reply;
	try {
		reply = withoutName(await ask(system, context, sender, changes), name);
	} catch (error) {
		// If something was already changed, say so instead of reporting an error
		if (!changes.length) throw error;
		console.error('Chat:', error.status ?? '', error.message);
	}
	if (reply) {
		conversation.messages = [
			...history,
			{ role: 'assistant', content: reply },
		].slice(-MAX_HISTORY);
	} else {
		// Left out of the conversation, so it doesn't affect later replies
		reply = changes.length
			? 'Done, it is.'
			: 'Answer that, I will not. Something else, ask me.';
	}
	// Added here rather than by Claude, so it only appears for real changes
	const notes = changes.map((change) => `\n-# ${change}`).join('');
	return reply.slice(0, MAX_REPLY - notes.length) + notes;
}

module.exports = {
	// Replies one at a time in each channel, so the conversation stays in order
	chat(channelId, message) {
		const conversation = conversationIn(channelId);
		const result = conversation.queue.then(() => answer(conversation, message));
		conversation.queue = result.catch(() => {});
		return result;
	},
};
