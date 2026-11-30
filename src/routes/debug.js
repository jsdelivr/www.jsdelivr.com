const os = require('os');
const childProcess = require('child_process');
const config = require('config');
const Bluebird = require('bluebird');
const { omit } = require('lodash');
const version = require('../../package.json').version;
const serverConfig = config.get('server');
let commit = 'git not available';

try {
	commit = process.env.SOURCE_COMMIT || childProcess.execSync('git log -1 "--format=%cd - commit %H"', { encoding: 'utf8' }).trim();
} catch {}

module.exports = async (ctx) => {
	if (!serverConfig.debugToken) {
		return ctx.status = 403;
	}

	ctx.body = {
		version,
		commit,
		osUptime: os.uptime(),
		freeMemory: os.freemem(),
		totalMemory: os.totalmem(),
		loadAverage: os.loadavg(),
		hostname: os.hostname(),
		networkInterfaces: os.networkInterfaces(),
		date: new Date().toISOString().substr(0, 10),
	};
};

module.exports.status = async (ctx) => {
	let delay = Math.min(Math.max(Number(ctx.params.delay) || 0, 0), 180) * 1000;
	let status = Math.min(Math.max(Number(ctx.params.status) || 200, 100), 700);

	return Bluebird.delay(delay).then(() => {
		ctx.set('Cache-Control', `public, max-age=${Number(ctx.params.maxAge) || 0}`);
		ctx.status = status;
		ctx.body = omit(ctx.headers, 'cloudflare-shared-secret');

		if (ctx.params.maxAge === 'none') {
			ctx.remove('Cache-Control');
		}
	});
};
