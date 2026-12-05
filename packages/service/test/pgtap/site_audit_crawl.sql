BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(15);

-- pgTAP records results in session temp tables owned by the test's login role.
DO $$
BEGIN
	EXECUTE format('GRANT USAGE ON SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL SEQUENCES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
END $$;

INSERT INTO organization (id, name, slug, created_at) VALUES ('org-crawl', 'Test Agency', 'test-agency-crawl', now());
INSERT INTO brands (id, name, website, organization_id) VALUES
	('crawl-a', 'Plumber A', 'https://a.example', 'org-crawl'),
	('crawl-b', 'Plumber B', 'https://b.example', 'org-crawl');
INSERT INTO site_audits (id, subject_id, flow, trigger, website, catalog_version, requests_limit, pages_planned) VALUES
	('00000000-0000-4000-8000-0000000000ca', 'crawl-a', 'full', 'manual', 'https://a.example', 1, 1500, 500),
	('00000000-0000-4000-8000-0000000000cb', 'crawl-b', 'full', 'manual', 'https://b.example', 1, 1500, 500);
INSERT INTO site_audit_pages (id, subject_id, audit_id, url, http_status, fetched_at) VALUES
	('00000000-0000-4000-8000-0000000000a1', 'crawl-a', '00000000-0000-4000-8000-0000000000ca', 'https://a.example/', 200, now()),
	('00000000-0000-4000-8000-0000000000b1', 'crawl-b', '00000000-0000-4000-8000-0000000000cb', 'https://b.example/', 200, now());
INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth, state, page_id) VALUES
	('crawl-a', '00000000-0000-4000-8000-0000000000ca', 'https://a.example/', 'sample', 0, 'fetched', '00000000-0000-4000-8000-0000000000a1'),
	('crawl-b', '00000000-0000-4000-8000-0000000000cb', 'https://b.example/', 'sample', 0, 'fetched', '00000000-0000-4000-8000-0000000000b1');
INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth) VALUES
	('crawl-b', '00000000-0000-4000-8000-0000000000cb', 'https://b.example/about', 'link', 1);
INSERT INTO site_audit_settings (subject_id, page_limit) VALUES ('crawl-b', 1000);

SELECT throws_ok(
	$$INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth)
		VALUES ('crawl-a', '00000000-0000-4000-8000-0000000000ca', 'https://a.example/', 'link', 1)$$,
	'23505',
	NULL,
	'a crawl finds each URL once'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth, state)
		VALUES ('crawl-a', '00000000-0000-4000-8000-0000000000ca', 'https://a.example/x', 'link', 1, 'skipped')$$,
	'23514',
	NULL,
	'a skipped URL says why'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth, page_id)
		VALUES ('crawl-a', '00000000-0000-4000-8000-0000000000ca', 'https://a.example/y', 'link', 1,
			'00000000-0000-4000-8000-0000000000b1')$$,
	'23514',
	NULL,
	'only a fetched URL names a page'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth, state, page_id)
		VALUES ('crawl-a', '00000000-0000-4000-8000-0000000000ca', 'https://a.example/z', 'link', 1, 'fetched',
			'00000000-0000-4000-8000-0000000000b1')$$,
	'23503',
	NULL,
	'a fetched URL names only a page of its own audit'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_settings (subject_id, page_limit) VALUES ('crawl-a', 2001)$$,
	'23514',
	NULL,
	'a full audit crawls at most 2,000 pages'
);

SET LOCAL ROLE visibility_subject;

SELECT is((SELECT count(*)::int FROM site_audit_crawl_urls), 0, 'no subject set: crawl URLs are hidden');
SELECT is((SELECT count(*)::int FROM site_audit_settings), 0, 'no subject set: settings are hidden');

SET LOCAL app.subject_id = 'crawl-a';

SELECT results_eq(
	$$SELECT DISTINCT subject_id FROM site_audit_crawl_urls$$,
	$$VALUES ('crawl-a')$$,
	'subject sees only its own crawl URLs'
);
SELECT is((SELECT count(*)::int FROM site_audit_settings), 0, 'subject can''t read another subject''s settings');

INSERT INTO site_audit_settings (subject_id, page_limit) VALUES ('crawl-a', 800);
UPDATE site_audit_crawl_urls SET state = 'skipped', skip_reason = 'robots' WHERE subject_id = 'crawl-b';
UPDATE site_audit_settings SET page_limit = 50 WHERE subject_id = 'crawl-b';

SELECT throws_ok(
	$$INSERT INTO site_audit_crawl_urls (subject_id, audit_id, url, found_via, depth)
		VALUES ('crawl-b', '00000000-0000-4000-8000-0000000000cb', 'https://b.example/new', 'link', 1)$$,
	'42501',
	NULL,
	'subject can''t add to another subject''s crawl'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_settings (subject_id, page_limit) VALUES ('crawl-b', 60)$$,
	'42501',
	NULL,
	'subject can''t write another subject''s settings'
);

RESET ROLE;

SELECT is(
	(SELECT state::text FROM site_audit_crawl_urls WHERE url = 'https://b.example/about'),
	'pending',
	'another subject''s crawl can''t be changed'
);
SELECT is(
	(SELECT page_limit::int FROM site_audit_settings WHERE subject_id = 'crawl-b'),
	1000,
	'another subject''s settings can''t be changed'
);
SELECT is(
	(SELECT page_limit::int FROM site_audit_settings WHERE subject_id = 'crawl-a'),
	800,
	'subject saves its own settings'
);

SET LOCAL ROLE visibility_agency;

SELECT is(
	(SELECT count(*)::int FROM site_audit_crawl_urls WHERE subject_id LIKE 'crawl-%'),
	3,
	'agency sees every subject''s crawl URLs'
);

SELECT * FROM finish();

ROLLBACK;
