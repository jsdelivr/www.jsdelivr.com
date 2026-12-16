const KoaRouter = require('koa-router');
const koaElasticUtils = require('elastic-apm-utils').koa;

const ogImage = require('../middleware/open-graph/image');
const sitemap = require('../middleware/sitemap');
const readme = require('../middleware/readme');

const algoliaNode = require('../lib/algolia-node');
const legacyMapping = require('../../data/legacy-mapping.json');

const ossCdnProjects = require('../assets/json/oss-cdn-projects.json');
const OSS_CDN_PROJECT_NAMES = Object.keys(ossCdnProjects);

const router = new KoaRouter();

/**
 * Security contact.
 */
koaElasticUtils.addRoutes(router, [ [ '/.well-known/security.txt' ] ], async (ctx) => {
	let expires = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);

	ctx.type = 'text/plain';
	ctx.body = `Contact: mailto:d@jsdelivr.com\nExpires: ${expires.toISOString()}\n`;
	ctx.set('Cache-Control', 'public, max-age=3600');
});

koaElasticUtils.addRoutes(router, [ [ '/security.txt' ] ], async (ctx) => {
	ctx.status = 301;
	return ctx.redirect('/.well-known/security.txt');
});

/**
 * Redirect old URLs #2.
 */
koaElasticUtils.addRoutes(router, [
	[ '/projects/:name' ],
], async (ctx) => {
	if (Object.hasOwn(legacyMapping, ctx.params.name)) {
		ctx.status = 301;
		return ctx.redirect(`/package/${legacyMapping[ctx.params.name].type}/${legacyMapping[ctx.params.name].name}`);
	}
});

/**
 * Additional redirects
 */
koaElasticUtils.addRoutes(router, [
	[ '/acceptable-use-policy-jsdelivr-net' ],
	[ '/privacy-policy-jsdelivr-com' ],
	[ '/privacy-policy-jsdelivr-net' ],
], async (ctx) => {
	ctx.status = 301;
	return ctx.redirect(`/terms${ctx.path}`);
});

koaElasticUtils.addRoutes(router, [ [ '/terms/acceptable-use-policy-jsdelivr-net' ] ], async (ctx) => {
	ctx.status = 301;
	return ctx.redirect(`/terms/terms-of-use`);
});

koaElasticUtils.addRoutes(router, [
	[ '/terms/privacy-policy-jsdelivr-com' ],
	[ '/terms/privacy-policy-jsdelivr-net' ],
], async (ctx) => {
	ctx.status = 301;
	return ctx.redirect(`/terms/privacy-policy`);
});

koaElasticUtils.addRoutes(router, [ [ '/terms/acceptable-use-policy-jsdelivr-net' ] ], async (ctx) => {
	ctx.status = 301;
	return ctx.redirect(`/terms/terms-of-use`);
});

koaElasticUtils.addRoutes(router, [ [ '/discord' ] ], async (ctx) => {
	ctx.status = 301;
	return ctx.redirect('https://discord.gg/by8AcrjvRB');
});

/**
 * Terms pages
 */
koaElasticUtils.addRoutes(router, [
	[ 'terms', '/terms/:currentPolicy' ],
], async (ctx) => {
	let data = {
		currentPolicy: ctx.params.currentPolicy,
	};

	ctx.body = await ctx.render('pages/terms.html', data);
	ctx.maxAge = 5 * 60;
});

/**
 * Sitemap
 */
koaElasticUtils.addRoutes(router, [
	[ '/sitemap/:page' ],
], sitemap);

/**
 * Package pages.
 */
koaElasticUtils.addRoutes(router, [
	[ '/package/npm/:name', '/package/:type(npm)/:scope(@[^/@]+)?/:name' ],
	[ '/package/gh/:user/:repo', '/package/:type(gh)/:user/:repo' ],
], async (ctx) => {
	let data = {
		type: ctx.params.type,
		name: ctx.params.name,
		user: ctx.params.user,
		repo: ctx.params.repo,
		scope: ctx.params.scope,
		..._.pick(ctx.query, [ 'path', 'tab', 'version', 'slide' ]),
	};

	try {
		let packageFullName = data.scope ? `${data.scope}/${data.name}` : data.name;

		if (data.type === 'npm') {
			data.package = await algoliaNode.getObjectWithCache(packageFullName);
		} else {
			data.package = Object.assign({}, ctx.params, { owner: { name: data.user, avatar: data.user } });
			packageFullName = `${data.user}/${data.repo}`;
		}

		if (data.package) {
			data.description = `A free, fast, and reliable CDN for ${packageFullName}. ${data.package.description || ''}`;
			data.package.readme = ' ';
		}
	} catch {}

	ctx.body = await ctx.render('pages/_package.html', data);
	ctx.maxAge = 5 * 60;
});

/**
 * Package readmes.
 */
koaElasticUtils.addRoutes(router, [
	[ '/readme/npm/:name/:version', '/readme/:type(npm)/:scope(@[^/@]+)?/:name/:version?' ],
	[ '/readme/gh/:user/:repo/:version', '/readme/:type(gh)/:user/:repo/:version?' ],
], readme);

/**
 * Custom CDN OSS pages.
 */
koaElasticUtils.addRoutes(router, [
	[ '/oss-cdn/:name' ],
], async (ctx) => {
	let name = ctx.params.name;

	if (!OSS_CDN_PROJECT_NAMES.includes(name)) {
		ctx.status = 404;
		ctx.body = await ctx.render(`pages/_404.html`);
		return;
	}

	let data = {
		name,
	};

	ctx.body = await ctx.render('pages/_oss-cdn-project.html', data);
	ctx.maxAge = 5 * 60;
});

/**
 * OG images
 */
koaElasticUtils.addRoutes(router, [
	[ '/open-graph/image/npm/:name', '/open-graph/image/:type(npm)/:scope(@[^/@]+)?/:name' ],
], ogImage);

module.exports = router;
