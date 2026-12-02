BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(14);

-- pgTAP records results in session temp tables owned by the test's login role.
DO $$
BEGIN
	EXECUTE format('GRANT USAGE ON SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
	EXECUTE format('GRANT ALL ON ALL SEQUENCES IN SCHEMA %s TO visibility_subject, visibility_agency', pg_my_temp_schema()::regnamespace);
END $$;

INSERT INTO organization (id, name, slug, created_at) VALUES ('org-canaries', 'Test Agency', 'test-agency-canaries', now());
INSERT INTO brands (id, name, website, organization_id) VALUES
	('canaries-a', 'Plumber A', 'https://a.example', 'org-canaries'),
	('canaries-b', 'Plumber B', 'https://b.example', 'org-canaries');
INSERT INTO location_canaries (subject_id, area_id, week_start, model, provider, web_search_enabled, fidelity_tier,
		point_id, location, radius_meters, local_prompt, probe_prompt) VALUES
	('canaries-a', gen_random_uuid(), '2031-06-02', 'google-ai-mode', 'dataforseo', true, 'T1', gen_random_uuid(),
		'{"pointId": "a", "latitude": 35.78, "longitude": -78.64, "country": "US", "timezone": "America/New_York"}',
		16000, 'plumber near me', 'what city am I in right now?'),
	('canaries-b', gen_random_uuid(), '2031-06-02', 'google-ai-mode', 'dataforseo', true, 'T1', gen_random_uuid(),
		'{"pointId": "b", "latitude": 35.78, "longitude": -78.64, "country": "US", "timezone": "America/New_York"}',
		16000, 'plumber near me', NULL);
INSERT INTO canary_route_weeks (model, provider, week_start, checks, judged, passed)
	VALUES ('google-ai-mode', 'pgtap-route', '2031-06-02', 2, 2, 1);

SELECT throws_ok(
	$$INSERT INTO location_canaries (subject_id, area_id, week_start, model, provider, web_search_enabled, fidelity_tier,
		point_id, location, radius_meters, local_prompt)
		SELECT subject_id, area_id, week_start, model, provider, web_search_enabled, fidelity_tier, point_id, location,
			radius_meters, local_prompt FROM location_canaries WHERE subject_id = 'canaries-a'$$,
	'23505',
	NULL,
	'a route runs one canary a week in an area'
);
SELECT throws_ok(
	$$UPDATE location_canaries SET week_start = '2031-06-03' WHERE subject_id = 'canaries-a'$$,
	'23514',
	NULL,
	'a canary''s week starts on a Monday'
);
SELECT throws_ok(
	$$UPDATE location_canaries SET status = 'complete', completed_at = now() WHERE subject_id = 'canaries-a'$$,
	'23514',
	NULL,
	'a complete canary has a verdict'
);
SELECT throws_ok(
	$$UPDATE location_canaries SET probe_answer = 'Raleigh' WHERE subject_id = 'canaries-b'$$,
	'23514',
	NULL,
	'a canary with no probe has no probe answer'
);
SELECT throws_ok(
	$$UPDATE canary_route_weeks SET passed = 3 WHERE provider = 'pgtap-route'$$,
	'23514',
	NULL,
	'a week passes no more canaries than it judged'
);

SET LOCAL ROLE visibility_subject;

SELECT is((SELECT count(*)::int FROM location_canaries), 0, 'no subject set: canaries are hidden');

SET LOCAL app.subject_id = 'canaries-a';

SELECT results_eq(
	$$SELECT subject_id FROM location_canaries$$,
	$$VALUES ('canaries-a')$$,
	'subject sees only its own canaries'
);

UPDATE location_canaries SET attempts = 9 WHERE subject_id = 'canaries-b';
DELETE FROM location_canaries WHERE subject_id = 'canaries-b';

SELECT throws_ok(
	$$INSERT INTO location_canaries (subject_id, area_id, week_start, model, provider, web_search_enabled, fidelity_tier,
		point_id, location, radius_meters, local_prompt)
		VALUES ('canaries-b', gen_random_uuid(), '2031-06-09', 'claude', 'anthropic-api', true, 'T4', gen_random_uuid(),
			'{}', 16000, 'plumber near me')$$,
	'42501',
	NULL,
	'subject can''t start a canary for another subject'
);

SELECT is(
	(SELECT passed FROM canary_route_weeks WHERE provider = 'pgtap-route'),
	1,
	'subject-scoped work reads every route''s weeks, to pause degraded ones'
);
SELECT throws_ok(
	$$UPDATE canary_route_weeks SET passed = 2 WHERE provider = 'pgtap-route'$$,
	'42501',
	NULL,
	'subject-scoped work can''t change a route''s weeks'
);
SELECT throws_ok(
	$$INSERT INTO canary_route_weeks (model, provider, week_start, checks, judged, passed)
		VALUES ('claude', 'pgtap-route', '2031-06-02', 1, 1, 1)$$,
	'42501',
	NULL,
	'subject-scoped work can''t record a route''s week'
);

RESET ROLE;

SELECT is(
	(SELECT attempts::int FROM location_canaries WHERE subject_id = 'canaries-b'),
	0,
	'another subject''s canary can''t be changed'
);

SET LOCAL ROLE visibility_agency;

SELECT is(
	(SELECT count(*)::int FROM location_canaries WHERE subject_id LIKE 'canaries-%'),
	2,
	'agency sees every subject''s canaries'
);
UPDATE canary_route_weeks SET passed = 2 WHERE provider = 'pgtap-route';
SELECT is((SELECT passed FROM canary_route_weeks WHERE provider = 'pgtap-route'), 2, 'the agency role records route weeks');

SELECT * FROM finish();

ROLLBACK;
