// This needs to run before any require() call.
const apm = require('elastic-apm-node');
const apmUtils = require('elastic-apm-utils');
apmUtils.apm.useConstrainedResources();

if (!global.apmClient) {
	global.apmClient = apm.start({});
	global.apmClient.addTransactionFilter(apmUtils.apm.transactionFilter());
}

require('./lib/startup');

const _ = require('lodash');
const config = require('config');
const { resolve } = require('node:path');
const isSafePath = require('is-safe-path');
const express = require('express');
const zlib = require('zlib');

const Koa = require('koa');
const koaStatic = require('koa-static');
const koaFavicon = require('koa-favicon');
const koaResponseTime = require('koa-response-time');
// const koaConditionalGet = require('koa-conditional-get');
const koaCompress = require('koa-compress');
const koaLogger = require('koa-logger');
const koaETag = require('@koa/etag');
const KoaRouter = require('koa-router');
const koaElasticUtils = require('elastic-apm-utils').koa;
const proxy = require('./proxy');
const assetsVersion = require('./lib/assets').version;
const getIpFromRequest = require('./lib/client-ip');

const serverConfig = config.get('server');
const stripTrailingSlash = require('./middleware/strip-trailing-slash');
const render = require('./middleware/render');
const debugHandler = require('./routes/debug');
const jsDelivrRouter = require('./routes/jsdelivr');
const legacyMapping = require('../data/legacy-mapping.json');
const coolifyUrl = (process.env.COOLIFY_URL || '').split(/[\s,]+/)[0].replace(/\/+$/, '');

let app = new Koa();
let router = new KoaRouter();

/**
 * Server config.
 */
app.name = serverConfig.name;
app.keys = serverConfig.keys;
app.silent = app.env === 'production';

app.use(async (ctx, next) => {
	ctx.request.ip = getIpFromRequest(ctx.req);
	return next();
});

/**
 * Set default headers.
 */
app.use(async (ctx, next) => {
	ctx.set(serverConfig.headers);
	return next();
});

/**
 * Handle favicon requests before anything else.
 */
app.use(koaFavicon(`${__dirname}/public/favicon.ico`));

/**
 * Log requests during development.
 */
if (app.env === 'development') {
	app.use(koaLogger({
		logger,
		useLevel: 'debug',
	}));
}

/**
 * Add a X-Response-Time header.
 */
app.use(koaResponseTime());

/**
 * Gzip compression.
 */
app.use(koaCompress({ br: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } } }));

/**
 * ETag support.
 */
// app.use(koaConditionalGet());
app.use(koaETag());

/**
 * Security: prevent directory traversal.
 */
app.use(async (ctx, next) => {
	if (isSafePath(ctx.path) && ctx.path.charAt(1) !== '/') {
		return next();
	}

	ctx.status = 403;
});

/**
 * Livereload support during development.
 */
if (app.env === 'development') {
	app.use(require('koa-livereload')({ port: 35729 }));
}

/**
 * Normalize URLs.
 */
app.use(stripTrailingSlash());

/**
 * Easier caching.
 */
app.use(async (ctx, next) => {
	await next();

	if (!ctx.res.allowCaching) {
		return;
	}

	if (!ctx.maxAge && ctx.status === 301) {
		ctx.maxAge = 24 * 60 * 60;
	}

	if (ctx.maxAge) {
		ctx.set('Cache-Control', `public, max-age=${ctx.maxAge}, must-revalidate, stale-while-revalidate=600, stale-if-error=86400`);
	} else if (ctx.expires) {
		ctx.set('Cache-Control', `public`);
		ctx.set('Expires', ctx.expires);
	}
});

/**
 * Ractive integration.
 */
app.use(render({
	views: __dirname + '/views/',
	revalidate: app.env === 'development',
	serverHost: app.env === 'production'
		? coolifyUrl || serverConfig.host
		: '',
	assetsHost: app.env === 'production'
		? coolifyUrl
			? `${coolifyUrl}/assets/${assetsVersion}`
			: serverConfig.assetsHost
		: `/assets/${assetsVersion}`,
	apiDocsHost: serverConfig.apiDocsHost,
	assetsVersion,
}, app));


/**
 * Redirect old URLs #1.
 */
app.use(async (ctx, next) => {
	if (!ctx.query._escaped_fragment_) {
		return next();
	}

	let name = ctx.query._escaped_fragment_.trim();

	if (Object.hasOwn(legacyMapping, name)) {
		ctx.status = 301;
		return ctx.redirect(`/package/${legacyMapping[name].type}/${legacyMapping[name].name}`);
	}
});

/**
 * Redirect previous Globalping pages.
 */
app.use(async (ctx, next) => {
	if (/^\/globalping(?:\/|$)/.test(ctx.path)) {
		ctx.status = 301;
		return ctx.redirect(`https://globalping.io${ctx.url.replace(/^\/[^/?]+/, '')}`);
	}

	return next();
});

/**
 * More accurate APM route names.
 */
router.use(koaElasticUtils.middleware(global.apmClient));

/**
 * Static files.
 */
router.use(
	'/assets/:v',
	async (ctx, next) => {
		ctx.set('X-Robots-Tag', 'noindex');

		ctx.originalPath = ctx.path;
		ctx.path = ctx.path.replace(/^\/[^/]+\/[^/]+/, '') || '/';

		if (app.env === 'production' && ctx.params.v === assetsVersion) {
			ctx.res.allowCaching = true;
		}

		return next();
	},
	koaStatic(__dirname + '/../dist/assets', {
		index: false,
		maxage: 365 * 24 * 60 * 60 * 1000,
		setHeaders (res) {
			if (res.allowCaching) {
				res.set('Cache-Control', 'public, max-age=31536000');
			} else {
				res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
			}
		},
	}),
	async (ctx) => {
		ctx.path = ctx.originalPath;
		// return next();
	},
);

router.use(koaStatic(__dirname + '/../dist', {
	index: false,
	maxage: 60 * 60 * 1000,
	setHeaders (res) {
		res.set('Cache-Control', 'public, max-age=3600');
	},
}));

router.use(async (ctx, next) => {
	ctx.res.allowCaching = ctx.res.allowCaching || (app.env === 'production' && !ctx.query.v);
	return next();
});

/**
 * Canonical links
 */
router.use(async (ctx, next) => {
	await next();

	if (ctx.status < 300) {
		ctx.append('Link', `<${serverConfig.host}${ctx.path}>; rel="canonical"`);
	}
});

/**
 * Debug endpoints.
 */
router.get('/debug/' + serverConfig.debugToken, debugHandler);
router.get('/debug/status/:status/:maxAge?/:delay?', debugHandler.status);

/**
 * Auth callback
 */
router.get('/auth/callback', '/auth/callback', async (ctx) => {
	let url = new URL(serverConfig.host);
	let redirect = ctx.query.redirect || '/';
	let redirectUrl = new URL(redirect, serverConfig.host);

	if (redirectUrl.origin !== url.origin) {
		redirectUrl = url;
	}

	ctx.redirect(redirectUrl.toString());
});

/**
 * Site-specific routes.
 */
router.use(jsDelivrRouter.routes(), jsDelivrRouter.allowedMethods());

/**
 * All other pages.
 */
koaElasticUtils.addRoutes(router, [
	[ '/(.*)', '/(.*)' ],
], async (ctx) => {
	let path = ctx.path.startsWith('/_') ? '/_404' : ctx.path;
	let template = 'pages/' + (path === '/' ? '_index' : path) + '.html';
	let data = {
		..._.pick(ctx.query, [ 'docs', 'limit', 'page', 'query', 'type', 'style' ]),
	};

	try {
		ctx.body = await ctx.render(template, data);
		ctx.maxAge = 5 * 60;
	} catch (e) {
		if (![ 'ENOENT', 'ENAMETOOLONG' ].includes(e.code) || e.path !== resolve(__dirname, 'views', template)) {
			throw e;
		}

		ctx.status = 404;
		ctx.body = await ctx.render('pages/_404.html');
	}
});

/**
 * Routing.
 */
app.use(async (ctx, next) => {
	try {
		await next();
	} catch (error) {
		if (error.status && error.status < 500) {
			throw error;
		}

		ctx.app.emit('error', error, ctx);
		ctx.status = 500;
		ctx.maxAge = 0;
		ctx.expires = null;
		ctx.body = await ctx.render('pages/_500.html');
	}
});

app.use(router.routes()).use(router.allowedMethods());

/**
 * Koa error handling.
 */
app.on('error', (error, ctx) => {
	let ignore = [ 'ECONNABORTED', 'ECONNRESET', 'EPIPE' ];

	if ((error.status && error.status < 500) || ignore.includes(error.code)) {
		return;
	}

	log.error('Koa server error.', error, { ctx });
});


/**
 * Main Express server.
 */
let server = express();

server.enable('trust proxy');
server.enable('strict routing');
server.enable('case sensitive routing');
server.disable('query parser');
server.disable('x-powered-by');
server.disable('etag');

/**
 * Redirect /blog to /blog/.
 */
server.use((req, res, next) => {
	if (req.path === '/blog') {
		return res.redirect(`${req.path}/`);
	}

	next();
});

server.use('/blog/robots.txt', (req, res) => {
	res.set('Content-Type', 'text/plain');
	return res.send(`User-agent: *
Sitemap: ${serverConfig.host}/blog/sitemap.xml
Disallow: /ghost/
Disallow: /p/
Disallow: /email/
Disallow: /r/`);
});

/**
 * Redirect old blog posts.
 */
server.use('/blog', (req, res, next) => {
	if (Object.hasOwn(serverConfig.blogRewrite, req.path)) {
		return res.redirect(301, `${serverConfig.host}${serverConfig.blogRewrite[req.path]}`);
	} else if (req.hostname === 'blog.jsdelivr.com') {
		return res.redirect(301, `${serverConfig.host}/blog${req.path}`);
	}

	next();
});

/**
 * Proxy blog requests to ghost.
 */
server.use('/blog', proxy(serverConfig.blogHost, app.env === 'development' ? `http://localhost:${serverConfig.port}` : coolifyUrl || serverConfig.host));

/**
 * Forward everything else to Koa (main website).
 */
server.use(app.callback());

module.exports = server;
