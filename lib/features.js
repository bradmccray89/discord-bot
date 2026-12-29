// Features still being worked on. Each is controlled by an environment variable:
//   FEATURE_SOUNDBOARD=<user id>,<user id>   only these people can use it
//   FEATURE_SOUNDBOARD=everyone              released
//   not set                                  off
const setting = (feature) =>
	(process.env[`FEATURE_${feature.toUpperCase()}`] ?? '').trim();

module.exports = {
	isOff: (feature) => setting(feature) === '',
	isReleased: (feature) => setting(feature) === 'everyone',
	isEnabledFor: (feature, userId) =>
		setting(feature) === 'everyone' ||
		setting(feature)
			.split(',')
			.some((id) => id.trim() === userId),
};
