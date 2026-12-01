BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(9);

-- pgTAP records results in session temp tables owned by the test's login role.
DO $$
BEGIN
	EXECUTE format('GRANT USAGE ON SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL SEQUENCES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
END $$;

INSERT INTO organization (id, name, slug, created_at) VALUES ('org-actions', 'Test Agency', 'test-agency-actions', now());
INSERT INTO brands (id, name, website, organization_id) VALUES
	('actions-a', 'Plumber A', 'https://a.example', 'org-actions'),
	('actions-b', 'Plumber B', 'https://b.example', 'org-actions');
INSERT INTO prompts (id, brand_id, value) VALUES
	('58000000-0000-0000-0000-00000000000a', 'actions-a', 'plumber near me'),
	('58000000-0000-0000-0000-00000000000b', 'actions-b', 'plumber near me');
INSERT INTO subject_actions (id, subject_id, kind, item_key, title, prompt_ids, done_on, marked_by) VALUES
	('59000000-0000-0000-0000-00000000000a', 'actions-a', 'opportunity', 'listings|claim angi', 'Claim Angi',
		'{58000000-0000-0000-0000-00000000000a}', '2026-11-01', 'staff'),
	('59000000-0000-0000-0000-00000000000b', 'actions-b', 'opportunity', 'listings|claim yelp', 'Claim Yelp',
		'{58000000-0000-0000-0000-00000000000b}', '2026-11-01', 'staff');

SELECT throws_ok(
	$$INSERT INTO subject_actions (subject_id, kind, item_key, title, prompt_ids, done_on, marked_by)
		VALUES ('actions-a', 'fact_mismatch', 'phone|x', 'x', '{58000000-0000-0000-0000-00000000000a}', '2026-11-01', 'staff')$$,
	'23514',
	NULL,
	'a corrected fact names its kind'
);
SELECT throws_ok(
	$$INSERT INTO subject_actions (subject_id, kind, item_key, title, prompt_ids, done_on, marked_by)
		VALUES ('actions-a', 'opportunity', 'k', 't', '{}', '2026-11-01', 'staff')$$,
	'23514',
	NULL,
	'an action has at least one prompt to re-check'
);
SELECT throws_ok(
	$$INSERT INTO grid_scans (subject_id, area_id, prompt_id, model, provider, web_search_enabled, fidelity_tier, point_kind, repeats, points_planned, action_id)
		VALUES ('actions-a', gen_random_uuid(), '58000000-0000-0000-0000-00000000000a', 'claude', 'anthropic', true, 'T4', 'centroid', 1, 1,
			'59000000-0000-0000-0000-00000000000b')$$,
	'23503',
	NULL,
	'a re-check belongs to an action of the same subject'
);

SET LOCAL ROLE visibility_subject;

SELECT is((SELECT count(*)::int FROM subject_actions), 0, 'no subject set: actions are hidden');

SET LOCAL app.subject_id = 'actions-a';

SELECT results_eq($$SELECT title FROM subject_actions$$, $$VALUES ('Claim Angi')$$, 'subject sees only its own actions');

UPDATE subject_actions SET note = 'changed' WHERE subject_id = 'actions-b';
DELETE FROM subject_actions WHERE subject_id = 'actions-b';

SELECT throws_ok(
	$$INSERT INTO subject_actions (subject_id, kind, item_key, title, prompt_ids, done_on, marked_by)
		VALUES ('actions-b', 'opportunity', 'k', 't', '{58000000-0000-0000-0000-00000000000b}', '2026-11-01', 'staff')$$,
	'42501',
	NULL,
	'subject can''t log an action for another subject'
);

RESET ROLE;

SELECT is((SELECT note FROM subject_actions WHERE subject_id = 'actions-b'), NULL, 'another subject''s action can''t be changed');
SELECT is((SELECT count(*)::int FROM subject_actions WHERE subject_id = 'actions-b'), 1, 'another subject''s action can''t be deleted');

SET LOCAL ROLE visibility_agency;

SELECT is((SELECT count(*)::int FROM subject_actions WHERE subject_id LIKE 'actions-%'), 2, 'agency sees every subject''s actions');

SELECT * FROM finish();

ROLLBACK;
