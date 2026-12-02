BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(11);

-- pgTAP records results in session temp tables owned by the test's login role.
DO $$
BEGIN
	EXECUTE format('GRANT USAGE ON SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL SEQUENCES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
END $$;

INSERT INTO organization (id, name, slug, created_at) VALUES ('org-links', 'Test Agency', 'test-agency-links', now());
INSERT INTO brands (id, name, website, organization_id) VALUES
	('links-a', 'Plumber A', 'https://a.example', 'org-links'),
	('links-b', 'Plumber B', 'https://b.example', 'org-links');
INSERT INTO report_links (subject_id, kind, token_hash, label, created_by) VALUES
	('links-a', 'client', repeat('a', 64), 'Owner', 'staff'),
	('links-b', 'prospect', repeat('b', 64), 'Prospect', 'staff');

SELECT throws_ok(
	$$INSERT INTO report_links (subject_id, kind, token_hash, label, created_by)
		VALUES ('links-a', 'client', repeat('b', 64), 'Again', 'staff')$$,
	'23505',
	NULL,
	'a token opens one link'
);
SELECT throws_ok(
	$$INSERT INTO report_links (subject_id, kind, token_hash, label, created_by)
		VALUES ('links-a', 'client', 'plain-token', 'Owner', 'staff')$$,
	'23514',
	NULL,
	'only a SHA-256 of the token is kept'
);
SELECT throws_ok(
	$$UPDATE report_links SET revoked_at = now() WHERE subject_id = 'links-a'$$,
	'23514',
	NULL,
	'a revoked link records who revoked it'
);

SET LOCAL ROLE visibility_subject;

SELECT is((SELECT count(*)::int FROM report_links), 0, 'no subject set: links are hidden');

SET LOCAL app.subject_id = 'links-a';

SELECT results_eq($$SELECT label FROM report_links$$, $$VALUES ('Owner')$$, 'subject sees only its own links');
SELECT is(
	(SELECT count(*)::int FROM report_links WHERE token_hash = repeat('b', 64)),
	0,
	'another subject''s token opens nothing in this subject''s scope'
);

UPDATE report_links SET revoked_at = now(), revoked_by = 'intruder' WHERE subject_id = 'links-b';

SELECT throws_ok(
	$$INSERT INTO report_links (subject_id, kind, token_hash, label, created_by)
		VALUES ('links-b', 'client', repeat('c', 64), 'Sneaky', 'staff')$$,
	'42501',
	NULL,
	'subject can''t make a link to another subject''s report'
);

RESET ROLE;

SELECT is((SELECT revoked_at FROM report_links WHERE subject_id = 'links-b'), NULL, 'another subject''s link can''t be revoked');

SET LOCAL ROLE visibility_agency;

SELECT is((SELECT count(*)::int FROM report_links WHERE subject_id LIKE 'links-%'), 2, 'agency finds any subject''s link');

RESET ROLE;

SELECT ok(
	NOT has_table_privilege('visibility_app', 'report_links', 'SELECT, INSERT, UPDATE, DELETE'),
	'the login role reaches no link before a scope is opened'
);
SELECT ok(
	EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'report_links'::regclass AND polname = 'subject_isolation'),
	'links are scoped to their subject'
);

SELECT * FROM finish();

ROLLBACK;
