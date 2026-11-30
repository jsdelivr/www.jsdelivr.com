const { isIP, isIPv6, SocketAddress } = require('node:net');
const config = require('config');
const proxyaddr = require('proxy-addr');

const cloudflareSharedSecret = config.get('server.cloudflareSharedSecret');
const trustedProxies = config.get('server.trustedProxies');

if (!Array.isArray(trustedProxies) || !trustedProxies.every(proxy => typeof proxy === 'string')) {
	throw new TypeError('SERVER_TRUSTED_PROXIES must be a JSON array of strings.');
}

const trustProxy = proxyaddr.compile([ ...trustedProxies, 'loopback', 'linklocal' ]);
const ipv6Zone = /%.*/;

function getSingleHeader (values) {
	return values?.length === 1 ? values[0] : undefined;
}

function normalizeIp (ip) {
	if (!isIPv6(ip)) {
		return ip;
	}

	// Use the unscoped address for telemetry and SocketAddress parsing.
	let unscopedIp = ip.replace(ipv6Zone, '');
	let { address } = new SocketAddress({ address: unscopedIp, family: 'ipv6' });
	return /^::ffff:(\d+(?:\.\d+){3})$/.exec(address)?.[1] ?? unscopedIp;
}

module.exports = function getIpFromRequest (req) {
	if (cloudflareSharedSecret) {
		let headers = req.headersDistinct;

		if (getSingleHeader(headers['cloudflare-shared-secret']) === cloudflareSharedSecret) {
			let ip = getSingleHeader(headers['cf-connecting-ip']);

			if (ip && isIP(ip)) {
				return normalizeIp(ip);
			}
		}
	}

	let ip = proxyaddr(req, address => isIP(address) !== 0 && trustProxy(address.replace(ipv6Zone, '')));
	return normalizeIp(ip && isIP(ip) ? ip : req.socket.remoteAddress ?? '');
};
