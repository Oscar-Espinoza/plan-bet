CREATE TABLE `comment_reactions` (
	`comment_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	PRIMARY KEY(`comment_id`, `user_id`, `kind`),
	FOREIGN KEY (`comment_id`) REFERENCES `game_comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "comment_reactions_kind_check" CHECK("comment_reactions"."kind" in ('clown', 'salt', 'fire', 'skull', 'var', 'laugh'))
);
--> statement-breakpoint
CREATE INDEX `comment_reactions_user_idx` ON `comment_reactions` (`user_id`);--> statement-breakpoint
DROP INDEX `game_comments_one_per_phase_uidx`;--> statement-breakpoint
ALTER TABLE `game_comments` ADD `reply_to_comment_id` text REFERENCES game_comments(id) ON DELETE restrict;--> statement-breakpoint
ALTER TABLE `game_comments` ADD `gif` integer CHECK(gif IS NULL OR gif BETWEEN 0 AND 8);--> statement-breakpoint
UPDATE game_comments SET reply_to_comment_id = parent_comment_id WHERE parent_comment_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `game_comments_root_per_phase_uidx` ON `game_comments` (`group_id`,`canonical_game_id`,`user_id`,`phase`) WHERE "game_comments"."parent_comment_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `game_comments_reply_per_target_uidx` ON `game_comments` (`group_id`,`canonical_game_id`,`user_id`,`phase`,coalesce(reply_to_comment_id, parent_comment_id)) WHERE "game_comments"."parent_comment_id" is not null;--> statement-breakpoint
CREATE INDEX `game_comments_reply_target_idx` ON `game_comments` (`reply_to_comment_id`);