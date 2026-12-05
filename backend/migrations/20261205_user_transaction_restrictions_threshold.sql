ALTER TABLE `users`
  ADD COLUMN `transactions_restricted_after` tinyint unsigned NOT NULL DEFAULT 0 AFTER `transactions_restricted`,
  ADD COLUMN `transactions_restriction_started_at` datetime DEFAULT NULL AFTER `transactions_restricted_after`;
