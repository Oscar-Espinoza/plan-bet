CREATE INDEX `buddy_messages_user_idx` ON `buddy_messages` (`user_id`);--> statement-breakpoint
CREATE INDEX `buddy_notes_user_idx` ON `buddy_notes` (`user_id`);--> statement-breakpoint
CREATE INDEX `comment_votes_user_idx` ON `comment_votes` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `credit_entries_wager_stake_uidx` ON `credit_entries` (`wager_id`) WHERE "credit_entries"."kind" = 'stake';--> statement-breakpoint
CREATE INDEX `credit_entries_settlement_run_idx` ON `credit_entries` (`settlement_run_id`);--> statement-breakpoint
CREATE INDEX `game_comments_user_idx` ON `game_comments` (`user_id`);--> statement-breakpoint
CREATE INDEX `game_snapshots_team_idx` ON `game_snapshots` (`team_id`);--> statement-breakpoint
CREATE INDEX `group_invites_invited_by_idx` ON `group_invites` (`invited_by_user_id`);--> statement-breakpoint
CREATE INDEX `groups_created_by_idx` ON `groups` (`created_by_user_id`);--> statement-breakpoint
-- The rules below hold whatever the application does. Production had no
-- violating rows when this was written (2026-12-11): no negative balance,
-- no wager with other than one stake, no duplicate idempotency key, no
-- running ingestion lease. A trigger only checks new writes.
-- Balance is a ledger sum, so "never negative" is checked on each debit.
CREATE TRIGGER credit_entries_no_negative_balance
BEFORE INSERT ON credit_entries
WHEN NEW.amount < 0
  AND (SELECT coalesce(sum(amount), 0) FROM credit_entries WHERE user_id = NEW.user_id) + NEW.amount < 0
BEGIN
  SELECT RAISE(ABORT, 'credit_entries: balance would go negative');
END;--> statement-breakpoint
-- A stake debits exactly its own wager's stake, for that wager's owner.
CREATE TRIGGER credit_entries_stake_matches_wager
BEFORE INSERT ON credit_entries
WHEN NEW.kind = 'stake'
  AND NEW.amount IS NOT (SELECT -stake FROM wagers WHERE id = NEW.wager_id AND user_id = NEW.user_id)
BEGIN
  SELECT RAISE(ABORT, 'credit_entries: stake must debit its own wager');
END;--> statement-breakpoint
-- Wagers and the ledger are append-only. Account deletion still cascades.
CREATE TRIGGER credit_entries_append_only
BEFORE UPDATE ON credit_entries
BEGIN
  SELECT RAISE(ABORT, 'credit_entries is append-only');
END;--> statement-breakpoint
CREATE TRIGGER wagers_append_only
BEFORE UPDATE ON wagers
BEGIN
  SELECT RAISE(ABORT, 'wagers is append-only');
END;--> statement-breakpoint
-- Status transitions are compare-and-set: only a pending invite and a
-- running ingestion lease may change status. Callers update with
-- "where status = 'pending'" / "'running'", so a lost race changes no row.
CREATE TRIGGER group_invites_status_final
BEFORE UPDATE OF status ON group_invites
WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'group_invites: status is final once it leaves pending');
END;--> statement-breakpoint
CREATE TRIGGER ingestion_runs_status_final
BEFORE UPDATE OF status ON ingestion_runs
WHEN OLD.status <> 'running'
BEGIN
  SELECT RAISE(ABORT, 'ingestion_runs: status is final once it leaves running');
END;
