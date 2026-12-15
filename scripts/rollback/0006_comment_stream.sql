-- Stop writes and export preview D1 first. Run as a single D1 batch.
-- Abort before any destructive DDL if v3-only content exists. Keep 0006
-- installed and roll forward in that case. Never discard real messages.
CREATE UNIQUE INDEX game_comments_one_per_phase_uidx ON game_comments(group_id,canonical_game_id,user_id,phase);
CREATE TABLE rollback_0006_guard (n INTEGER NOT NULL CHECK(n=0));
INSERT INTO rollback_0006_guard SELECT count(*) FROM comment_reactions;
INSERT INTO rollback_0006_guard SELECT count(*) FROM game_comments WHERE gif IS NOT NULL OR (reply_to_comment_id IS NOT NULL AND reply_to_comment_id IS NOT parent_comment_id);
DROP TABLE rollback_0006_guard;
DROP INDEX game_comments_reply_target_idx;
DROP INDEX game_comments_root_per_phase_uidx;
DROP INDEX game_comments_reply_per_target_uidx;
ALTER TABLE game_comments DROP COLUMN reply_to_comment_id;
ALTER TABLE game_comments DROP COLUMN gif;
DROP TABLE comment_reactions;
DELETE FROM d1_migrations WHERE name='0006_comment_stream.sql';
