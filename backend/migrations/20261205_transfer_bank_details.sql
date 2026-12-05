ALTER TABLE `transfers`
  ADD COLUMN `swift_bic_number` varchar(32) DEFAULT NULL AFTER `bank_country`,
  ADD COLUMN `routing_number_aba` varchar(32) DEFAULT NULL AFTER `swift_bic_number`,
  ADD COLUMN `intermediary_routing_number_aba` varchar(32) DEFAULT NULL AFTER `routing_number_aba`,
  ADD COLUMN `intermediary_bank_name` varchar(120) DEFAULT NULL AFTER `intermediary_routing_number_aba`;
