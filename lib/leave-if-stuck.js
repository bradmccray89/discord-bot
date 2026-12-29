const { VoiceConnectionStatus } = require('@discordjs/voice');

const JOIN_MS = 10000;

// Joining can occasionally hang. Give up, so the next sound can start fresh.
module.exports = function leaveIfStuck(connection, what) {
	const timer = setTimeout(() => {
		console.error(`${what}: could not connect to voice, giving up.`);
		if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
			connection.destroy();
		}
	}, JOIN_MS);
	connection.once(VoiceConnectionStatus.Ready, () => clearTimeout(timer));
	connection.once(VoiceConnectionStatus.Destroyed, () => clearTimeout(timer));
};
