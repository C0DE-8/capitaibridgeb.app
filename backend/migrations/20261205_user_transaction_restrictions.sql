ALTER TABLE `users`
  ADD COLUMN `transactions_restricted` tinyint(1) NOT NULL DEFAULT 0 AFTER `acct_status`;
