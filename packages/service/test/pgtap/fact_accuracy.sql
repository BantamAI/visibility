BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(13);

-- pgTAP records results in session temp tables owned by the test's login role.
DO $$
BEGIN
	EXECUTE format('GRANT USAGE ON SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL SEQUENCES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
END $$;

INSERT INTO organization (id, name, slug, created_at) VALUES ('org-facts', 'Test Agency', 'test-agency-facts', now());
INSERT INTO brands (id, name, website, organization_id) VALUES
	('facts-a', 'Plumber A', 'https://a.example', 'org-facts'),
	('facts-b', 'Plumber B', 'https://b.example', 'org-facts');
INSERT INTO prompts (id, brand_id, value) VALUES
	('56000000-0000-0000-0000-00000000000a', 'facts-a', 'Is Plumber A licensed?'),
	('56000000-0000-0000-0000-00000000000b', 'facts-b', 'Is Plumber B licensed?');
INSERT INTO prompt_runs (id, prompt_id, brand_id, model, version, web_search_enabled, raw_output) VALUES
	('57000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-00000000000a', 'facts-a', 'claude', 'v1', true, '{}'),
	('57000000-0000-0000-0000-00000000000b', '56000000-0000-0000-0000-00000000000b', 'facts-b', 'claude', 'v1', true, '{}');
INSERT INTO answer_fact_claims (run_id, subject_id, position, kind, passage, claim) VALUES
	('57000000-0000-0000-0000-00000000000a', 'facts-b', 1, 'phone', 'Call 919-555-0100', '{"kind":"phone","phone":"+19195550100"}'),
	('57000000-0000-0000-0000-00000000000b', 'facts-b', 1, 'insured', 'It is insured', '{"kind":"insured","insured":true}');
INSERT INTO subject_facts (subject_id, licensed, updated_by) VALUES
	('facts-a', true, 'staff'),
	('facts-b', false, 'staff');

SELECT is(
	(SELECT subject_id FROM answer_fact_claims WHERE run_id = '57000000-0000-0000-0000-00000000000a'),
	'facts-a',
	'a claim takes its run''s subject, whatever the writer claimed'
);
SELECT throws_ok(
	$$INSERT INTO answer_fact_claims (run_id, position, kind, passage, claim)
		VALUES ('57000000-0000-0000-0000-00000000000a', 2, 'hours', 'Open 24/7', '{"kind":"phone","phone":"+19195550100"}')$$,
	'23514',
	NULL,
	'a claim''s kind is the kind it stores'
);

SET LOCAL ROLE visibility_subject;

SELECT is((SELECT count(*)::int FROM answer_fact_claims), 0, 'no subject set: claims are hidden');
SELECT is((SELECT count(*)::int FROM subject_facts), 0, 'no subject set: facts are hidden');

SET LOCAL app.subject_id = 'facts-a';

SELECT results_eq($$SELECT passage FROM answer_fact_claims$$, $$VALUES ('Call 919-555-0100')$$, 'subject sees only its own claims');
SELECT results_eq($$SELECT licensed FROM subject_facts$$, $$VALUES (true)$$, 'subject sees only its own facts');

UPDATE subject_facts SET licensed = true WHERE subject_id = 'facts-b';
DELETE FROM answer_fact_claims WHERE subject_id = 'facts-b';

SELECT throws_ok(
	$$INSERT INTO subject_facts (subject_id, insured, updated_by) VALUES ('facts-b', true, 'staff')
		ON CONFLICT (subject_id) DO UPDATE SET insured = true$$,
	'42501',
	NULL,
	'subject can''t write another subject''s facts'
);
SELECT throws_ok(
	$$INSERT INTO answer_fact_claims (run_id, position, kind, passage, claim)
		VALUES ('57000000-0000-0000-0000-00000000000b', 2, 'insured', 'Planted', '{"kind":"insured","insured":false}')$$,
	'42501',
	NULL,
	'subject can''t add a claim to another subject''s run'
);
SELECT lives_ok(
	$$UPDATE subject_facts SET insured = true WHERE subject_id = 'facts-a'$$,
	'subject can update its own facts'
);

RESET ROLE;

SELECT is(
	(SELECT licensed FROM subject_facts WHERE subject_id = 'facts-b'),
	false,
	'cross-subject update changed nothing'
);
SELECT is(
	(SELECT count(*)::int FROM answer_fact_claims WHERE subject_id = 'facts-b'),
	1,
	'cross-subject delete changed nothing'
);

SET LOCAL ROLE visibility_agency;

SELECT is((SELECT count(*)::int FROM answer_fact_claims), 2, 'agency sees every subject''s claims');

RESET ROLE;

DELETE FROM prompt_runs WHERE brand_id = 'facts-b';
DELETE FROM prompts WHERE brand_id = 'facts-b';
DELETE FROM brands WHERE id = 'facts-b';
SELECT is(
	(SELECT count(*)::int FROM subject_facts WHERE subject_id = 'facts-b')
		+ (SELECT count(*)::int FROM answer_fact_claims WHERE subject_id = 'facts-b'),
	0,
	'deleting a subject deletes its facts and claims'
);

SELECT * FROM finish(true);

ROLLBACK;
