BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(16);

-- pgTAP records results in session temp tables owned by the test's login role.
DO $$
BEGIN
	EXECUTE format('GRANT USAGE ON SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL SEQUENCES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
END $$;

INSERT INTO organization (id, name, slug, created_at) VALUES ('org-audits', 'Test Agency', 'test-agency-audits', now());
INSERT INTO brands (id, name, website, organization_id) VALUES
	('audits-a', 'Plumber A', 'https://a.example', 'org-audits'),
	('audits-b', 'Plumber B', 'https://b.example', 'org-audits');
INSERT INTO site_audits (id, subject_id, flow, trigger, website, catalog_version, requests_limit, pages_planned) VALUES
	('00000000-0000-4000-8000-00000000000a', 'audits-a', 'quick', 'manual', 'https://a.example', 1, 75, 10),
	('00000000-0000-4000-8000-00000000000b', 'audits-b', 'quick', 'manual', 'https://b.example', 1, 75, 10);
INSERT INTO site_audit_pages (id, subject_id, audit_id, url, http_status, fetched_at, priority) VALUES
	('00000000-0000-4000-8000-0000000000a1', 'audits-a', '00000000-0000-4000-8000-00000000000a', 'https://a.example/', 200, now(), '{homepage}'),
	('00000000-0000-4000-8000-0000000000b1', 'audits-b', '00000000-0000-4000-8000-00000000000b', 'https://b.example/', 200, now(), '{homepage}');
INSERT INTO site_audit_results (subject_id, audit_id, page_id, check_id, status, evidence) VALUES
	('audits-a', '00000000-0000-4000-8000-00000000000a', NULL, 'sitemap', 'pass', '{"text": "ok"}'),
	('audits-a', '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000a1', 'noindex', 'pass', '{"text": "ok"}'),
	('audits-b', '00000000-0000-4000-8000-00000000000b', NULL, 'sitemap', 'fail', '{"text": "missing"}');

SELECT throws_ok(
	$$INSERT INTO site_audits (subject_id, flow, trigger, website, catalog_version, requests_limit, pages_planned)
		VALUES ('audits-a', 'full', 'manual', 'https://a.example', 1, 1500, 500)$$,
	'23505',
	NULL,
	'a subject runs one audit at a time'
);
SELECT throws_ok(
	$$UPDATE site_audits SET status = 'complete', started_at = now(), completed_at = now()
		WHERE subject_id = 'audits-a'$$,
	'23514',
	NULL,
	'a complete audit has a score'
);
SELECT throws_ok(
	$$UPDATE site_audits SET status = 'failed', completed_at = now() WHERE subject_id = 'audits-a'$$,
	'23514',
	NULL,
	'a failed audit says why'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_results (subject_id, audit_id, check_id, status, evidence)
		VALUES ('audits-a', '00000000-0000-4000-8000-00000000000a', 'sitemap', 'fail', '{"text": "again"}')$$,
	'23505',
	NULL,
	'an audit has one site-wide result per check'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_results (subject_id, audit_id, page_id, check_id, status, evidence)
		VALUES ('audits-a', '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000b1',
			'https-ok', 'pass', '{"text": "ok"}')$$,
	'23503',
	NULL,
	'a result names only a page of its own audit'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_pages (subject_id, audit_id, url)
		VALUES ('audits-b', '00000000-0000-4000-8000-00000000000a', 'https://a.example/about')$$,
	'23503',
	NULL,
	'a page belongs to an audit of the same subject'
);

SET LOCAL ROLE visibility_subject;

SELECT is((SELECT count(*)::int FROM site_audits), 0, 'no subject set: audits are hidden');

SET LOCAL app.subject_id = 'audits-a';

SELECT results_eq($$SELECT subject_id FROM site_audits$$, $$VALUES ('audits-a')$$, 'subject sees only its own audits');
SELECT results_eq(
	$$SELECT DISTINCT subject_id FROM site_audit_pages$$,
	$$VALUES ('audits-a')$$,
	'subject sees only its own audit pages'
);
SELECT is(
	(SELECT count(*)::int FROM site_audit_results WHERE subject_id = 'audits-b'),
	0,
	'subject can''t read another subject''s results'
);

UPDATE site_audits SET status = 'cancelled', completed_at = now() WHERE subject_id = 'audits-b';
UPDATE site_audit_results SET status = 'pass' WHERE subject_id = 'audits-b';
DELETE FROM site_audit_pages WHERE subject_id = 'audits-b';

SELECT throws_ok(
	$$INSERT INTO site_audits (subject_id, flow, trigger, website, catalog_version, requests_limit, pages_planned)
		VALUES ('audits-b', 'quick', 'manual', 'https://b.example', 1, 75, 10)$$,
	'42501',
	NULL,
	'subject can''t start an audit for another subject'
);
SELECT throws_ok(
	$$INSERT INTO site_audit_results (subject_id, audit_id, check_id, status, evidence)
		VALUES ('audits-b', '00000000-0000-4000-8000-00000000000b', 'robots-valid', 'pass', '{"text": "ok"}')$$,
	'42501',
	NULL,
	'subject can''t add results to another subject''s audit'
);

RESET ROLE;

SELECT is(
	(SELECT status::text FROM site_audits WHERE subject_id = 'audits-b'),
	'queued',
	'another subject''s audit can''t be cancelled'
);
SELECT is(
	(SELECT status::text FROM site_audit_results WHERE subject_id = 'audits-b'),
	'fail',
	'another subject''s results can''t be changed'
);
SELECT is(
	(SELECT count(*)::int FROM site_audit_pages WHERE subject_id = 'audits-b'),
	1,
	'another subject''s pages can''t be deleted'
);

SET LOCAL ROLE visibility_agency;

SELECT is(
	(SELECT count(*)::int FROM site_audits WHERE subject_id LIKE 'audits-%'),
	2,
	'agency sees every subject''s audits'
);

SELECT * FROM finish();

ROLLBACK;
