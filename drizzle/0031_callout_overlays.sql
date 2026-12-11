ALTER TABLE `drafts` ADD `burn_captions` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `segments` ADD `callouts` text;--> statement-breakpoint
-- Keep the local prototype record for recovery. Inventory its live targets once and retain
-- the first valid occurrence of each ID in each draft, in original drawing order.
WITH entries AS (
  SELECT clip.id AS clip_id, clip.draft_id, a.key AS ordinal,
         CASE WHEN a.type = 'object' THEN a.value ELSE '{}' END AS item
  FROM local_settings AS s
  JOIN json_each(CASE WHEN json_valid(s.value) AND substr(trim(s.value),1,1) = '['
                      THEN s.value ELSE '[]' END) AS a
  JOIN segments AS clip ON clip.id = json_extract(CASE WHEN a.type = 'object' THEN a.value ELSE '{}' END, '$.clipId')
                       AND s.key = 'prototype.callouts.v1.' || clip.draft_id
), valid AS (
  SELECT *, row_number() OVER (PARTITION BY draft_id, item ->> '$.id' ORDER BY ordinal) AS occurrence
  FROM entries
  WHERE item ->> '$.type' = 'arrow'
    AND json_type(item, '$.id') = 'text'
    AND length(item ->> '$.id') BETWEEN 1 AND 128
    AND (item ->> '$.id') NOT GLOB '*[^a-zA-Z0-9_-]*'
    AND json_type(item, '$.x') IN ('integer','real') AND (item ->> '$.x') BETWEEN 0 AND 1
    AND json_type(item, '$.y') IN ('integer','real') AND (item ->> '$.y') BETWEEN 0 AND 1
    AND json_type(item, '$.startMs') IN ('integer','real') AND (item ->> '$.startMs') >= 0
    AND json_type(item, '$.endMs') IN ('integer','real') AND (item ->> '$.endMs') > (item ->> '$.startMs')
), grouped AS (
  SELECT clip_id, json_group_array(json_object(
    'id', item ->> '$.id', 'type', 'arrow', 'x', item ->> '$.x', 'y', item ->> '$.y',
    'startMs', item ->> '$.startMs', 'endMs', item ->> '$.endMs'
  )) AS value
  FROM (SELECT clip_id, item FROM valid WHERE occurrence = 1 ORDER BY ordinal)
  GROUP BY clip_id
)
UPDATE segments SET callouts = grouped.value FROM grouped WHERE segments.id = grouped.clip_id;
