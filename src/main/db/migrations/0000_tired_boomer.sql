CREATE TABLE `employee` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`password_hash` text NOT NULL,
	`card_code` text,
	`role_id` integer NOT NULL,
	`max_discount_bp` integer,
	`phone` text DEFAULT '' NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`must_change_pwd` integer DEFAULT 0 NOT NULL,
	`last_login_at` integer,
	`deleted_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`role_id`) REFERENCES `role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `employee_code_unique` ON `employee` (`code`);--> statement-breakpoint
CREATE UNIQUE INDEX `employee_card_code_unique` ON `employee` (`card_code`);--> statement-breakpoint
CREATE TABLE `employee_login_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`employee_id` integer,
	`login_code` text DEFAULT '' NOT NULL,
	`terminal_id` integer,
	`action` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_login_log_emp` ON `employee_login_log` (`employee_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `permission` (
	`code` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`module` text NOT NULL,
	`parent_code` text,
	`sort` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pos_terminal` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`mode` text DEFAULT 'standalone' NOT NULL,
	`device_fingerprint` text,
	`approved` integer DEFAULT 1 NOT NULL,
	`approved_by` integer,
	`last_seen_at` integer,
	`status` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pos_terminal_code_unique` ON `pos_terminal` (`code`);--> statement-breakpoint
CREATE TABLE `role` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`is_system` integer DEFAULT 0 NOT NULL,
	`max_discount_bp` integer DEFAULT 10000 NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `role_code_unique` ON `role` (`code`);--> statement-breakpoint
CREATE TABLE `role_permission` (
	`role_id` integer NOT NULL,
	`permission_code` text NOT NULL,
	PRIMARY KEY(`role_id`, `permission_code`),
	FOREIGN KEY (`role_id`) REFERENCES `role`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`permission_code`) REFERENCES `permission`(`code`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `store` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`short_name` text DEFAULT '' NOT NULL,
	`address` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`logo_path` text DEFAULT '' NOT NULL,
	`receipt_footer` text DEFAULT '' NOT NULL,
	`pay_qr_path` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `brand` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `brand_name_unique` ON `brand` (`name`);--> statement-breakpoint
CREATE TABLE `category` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`parent_id` integer,
	`code` text,
	`name` text NOT NULL,
	`level` integer DEFAULT 1 NOT NULL,
	`path` text DEFAULT '/' NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `category_code_unique` ON `category` (`code`);--> statement-breakpoint
CREATE INDEX `idx_category_path` ON `category` (`path`);--> statement-breakpoint
CREATE TABLE `price_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sku_id` integer NOT NULL,
	`price_type` text NOT NULL,
	`old_price` integer,
	`new_price` integer NOT NULL,
	`source` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_price_history_sku` ON `price_history` (`sku_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `product` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`short_name` text DEFAULT '' NOT NULL,
	`pinyin` text DEFAULT '' NOT NULL,
	`category_id` integer,
	`brand_id` integer,
	`unit_id` integer,
	`supplier_id` integer,
	`product_type` text DEFAULT 'normal' NOT NULL,
	`spec_mode` text DEFAULT 'single' NOT NULL,
	`spec_def` text,
	`allow_discount` integer DEFAULT 1 NOT NULL,
	`earn_points` integer DEFAULT 1 NOT NULL,
	`shelf_life_days` integer,
	`origin` text DEFAULT '' NOT NULL,
	`image_path` text DEFAULT '' NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`deleted_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`category_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`brand_id`) REFERENCES `brand`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `unit`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`supplier_id`) REFERENCES `supplier`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_code_unique` ON `product` (`code`);--> statement-breakpoint
CREATE INDEX `idx_product_pinyin` ON `product` (`pinyin`);--> statement-breakpoint
CREATE INDEX `idx_product_name` ON `product` (`name`);--> statement-breakpoint
CREATE INDEX `idx_product_category` ON `product` (`category_id`);--> statement-breakpoint
CREATE TABLE `product_barcode` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`barcode` text NOT NULL,
	`sku_id` integer NOT NULL,
	`is_primary` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_barcode_barcode_unique` ON `product_barcode` (`barcode`);--> statement-breakpoint
CREATE INDEX `idx_barcode_sku` ON `product_barcode` (`sku_id`);--> statement-breakpoint
CREATE TABLE `product_combo_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`combo_sku_id` integer NOT NULL,
	`child_sku_id` integer NOT NULL,
	`qty` integer NOT NULL,
	`price_weight` integer DEFAULT 0 NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`combo_sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`child_sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_combo_child` ON `product_combo_item` (`combo_sku_id`,`child_sku_id`);--> statement-breakpoint
CREATE TABLE `product_sku` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`product_id` integer NOT NULL,
	`sku_code` text NOT NULL,
	`spec_text` text DEFAULT '' NOT NULL,
	`spec_values` text,
	`retail_price` integer NOT NULL,
	`member_price` integer,
	`wholesale_price` integer,
	`ref_purchase_price` integer,
	`stock_base_sku_id` integer,
	`stock_ratio` integer DEFAULT 1 NOT NULL,
	`min_stock` integer,
	`max_stock` integer,
	`is_default` integer DEFAULT 1 NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`stock_base_sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_sku_sku_code_unique` ON `product_sku` (`sku_code`);--> statement-breakpoint
CREATE INDEX `idx_sku_product` ON `product_sku` (`product_id`);--> statement-breakpoint
CREATE TABLE `quick_panel_group` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT '#1677ff' NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `quick_panel_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`group_id` integer NOT NULL,
	`item_type` text DEFAULT 'sku' NOT NULL,
	`sku_id` integer,
	`label` text NOT NULL,
	`color` text DEFAULT '' NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `quick_panel_group`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `supplier` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text,
	`name` text NOT NULL,
	`contact` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`address` text DEFAULT '' NOT NULL,
	`bank_info` text DEFAULT '' NOT NULL,
	`payable_amount` integer DEFAULT 0 NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`deleted_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `supplier_code_unique` ON `supplier` (`code`);--> statement-breakpoint
CREATE TABLE `unit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `unit_name_unique` ON `unit` (`name`);--> statement-breakpoint
CREATE TABLE `inventory` (
	`sku_id` integer PRIMARY KEY NOT NULL,
	`qty` integer DEFAULT 0 NOT NULL,
	`cost_amount` integer DEFAULT 0 NOT NULL,
	`frozen` integer DEFAULT 0 NOT NULL,
	`last_in_at` integer,
	`last_out_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `inventory_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sku_id` integer NOT NULL,
	`biz_type` text NOT NULL,
	`biz_id` text NOT NULL,
	`biz_no` text NOT NULL,
	`biz_line_id` integer,
	`qty_change` integer NOT NULL,
	`qty_after` integer NOT NULL,
	`cost_change` integer NOT NULL,
	`cost_amount_after` integer NOT NULL,
	`biz_date` text NOT NULL,
	`terminal_id` integer,
	`operator_id` integer,
	`remark` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_ledger_sku_time` ON `inventory_ledger` (`sku_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_ledger_biz` ON `inventory_ledger` (`biz_type`,`biz_id`);--> statement-breakpoint
CREATE INDEX `idx_ledger_date` ON `inventory_ledger` (`biz_date`);--> statement-breakpoint
CREATE TABLE `purchase_order` (
	`id` text PRIMARY KEY NOT NULL,
	`order_no` text NOT NULL,
	`type` text NOT NULL,
	`supplier_id` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`total_qty` integer DEFAULT 0 NOT NULL,
	`total_amount` integer DEFAULT 0 NOT NULL,
	`biz_date` text NOT NULL,
	`approved_by` integer,
	`approved_at` integer,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`supplier_id`) REFERENCES `supplier`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_order_order_no_unique` ON `purchase_order` (`order_no`);--> statement-breakpoint
CREATE INDEX `idx_po_supplier` ON `purchase_order` (`supplier_id`,`biz_date`);--> statement-breakpoint
CREATE TABLE `purchase_order_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`purchase_order_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`sku_id` integer NOT NULL,
	`barcode` text DEFAULT '' NOT NULL,
	`product_name` text NOT NULL,
	`spec_text` text DEFAULT '' NOT NULL,
	`unit_name` text DEFAULT '' NOT NULL,
	`qty` integer NOT NULL,
	`price` integer NOT NULL,
	`amount` integer NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_poi_order` ON `purchase_order_item` (`purchase_order_id`);--> statement-breakpoint
CREATE TABLE `stock_adjust` (
	`id` text PRIMARY KEY NOT NULL,
	`adjust_no` text NOT NULL,
	`type` text NOT NULL,
	`reason_code` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`total_qty` integer DEFAULT 0 NOT NULL,
	`total_cost_amount` integer DEFAULT 0 NOT NULL,
	`biz_date` text NOT NULL,
	`approved_by` integer,
	`approved_at` integer,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`approved_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stock_adjust_adjust_no_unique` ON `stock_adjust` (`adjust_no`);--> statement-breakpoint
CREATE TABLE `stock_adjust_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`stock_adjust_id` text NOT NULL,
	`sku_id` integer NOT NULL,
	`barcode` text DEFAULT '' NOT NULL,
	`product_name` text NOT NULL,
	`spec_text` text DEFAULT '' NOT NULL,
	`qty` integer NOT NULL,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`cost_amount` integer DEFAULT 0 NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`stock_adjust_id`) REFERENCES `stock_adjust`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `stocktake` (
	`id` text PRIMARY KEY NOT NULL,
	`stocktake_no` text NOT NULL,
	`scope_type` text NOT NULL,
	`scope_value` text,
	`freeze_sales` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'counting' NOT NULL,
	`snapshot_at` integer NOT NULL,
	`profit_qty` integer DEFAULT 0 NOT NULL,
	`profit_amount` integer DEFAULT 0 NOT NULL,
	`loss_qty` integer DEFAULT 0 NOT NULL,
	`loss_amount` integer DEFAULT 0 NOT NULL,
	`approved_by` integer,
	`approved_at` integer,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`approved_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stocktake_stocktake_no_unique` ON `stocktake` (`stocktake_no`);--> statement-breakpoint
CREATE TABLE `stocktake_count_record` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`stocktake_id` text NOT NULL,
	`sku_id` integer NOT NULL,
	`zone` text DEFAULT '' NOT NULL,
	`qty` integer NOT NULL,
	`counted_by` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`stocktake_id`) REFERENCES `stocktake`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`counted_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_stocktake_rec` ON `stocktake_count_record` (`stocktake_id`,`sku_id`);--> statement-breakpoint
CREATE TABLE `stocktake_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`stocktake_id` text NOT NULL,
	`sku_id` integer NOT NULL,
	`barcode` text DEFAULT '' NOT NULL,
	`product_name` text NOT NULL,
	`spec_text` text DEFAULT '' NOT NULL,
	`book_qty` integer NOT NULL,
	`counted_qty` integer,
	`diff_qty` integer,
	`unit_cost` integer,
	`diff_amount` integer,
	FOREIGN KEY (`stocktake_id`) REFERENCES `stocktake`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_stocktake_sku` ON `stocktake_item` (`stocktake_id`,`sku_id`);--> statement-breakpoint
CREATE TABLE `supplier_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`supplier_id` integer NOT NULL,
	`biz_type` text NOT NULL,
	`biz_id` text NOT NULL,
	`biz_no` text NOT NULL,
	`amount_change` integer NOT NULL,
	`balance_after` integer NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`supplier_id`) REFERENCES `supplier`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_supplier_ledger` ON `supplier_ledger` (`supplier_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `supplier_payment` (
	`id` text PRIMARY KEY NOT NULL,
	`payment_no` text NOT NULL,
	`supplier_id` integer NOT NULL,
	`amount` integer NOT NULL,
	`pay_method` text NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`supplier_id`) REFERENCES `supplier`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `supplier_payment_payment_no_unique` ON `supplier_payment` (`payment_no`);--> statement-breakpoint
CREATE TABLE `member` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`card_no` text NOT NULL,
	`phone` text NOT NULL,
	`phone_last4` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`gender` integer DEFAULT 0 NOT NULL,
	`birthday` text,
	`birthday_md` text,
	`level_id` integer NOT NULL,
	`points` integer DEFAULT 0 NOT NULL,
	`balance_principal` integer DEFAULT 0 NOT NULL,
	`balance_gift` integer DEFAULT 0 NOT NULL,
	`total_spent` integer DEFAULT 0 NOT NULL,
	`total_orders` integer DEFAULT 0 NOT NULL,
	`pay_password_hash` text,
	`last_visit_at` integer,
	`status` integer DEFAULT 1 NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`deleted_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`level_id`) REFERENCES `member_level`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_card_no_unique` ON `member` (`card_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `member_phone_unique` ON `member` (`phone`);--> statement-breakpoint
CREATE INDEX `idx_member_last4` ON `member` (`phone_last4`);--> statement-breakpoint
CREATE INDEX `idx_member_birthday` ON `member` (`birthday_md`);--> statement-breakpoint
CREATE TABLE `member_balance_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`biz_type` text NOT NULL,
	`biz_id` text NOT NULL,
	`biz_no` text NOT NULL,
	`principal_change` integer NOT NULL,
	`gift_change` integer NOT NULL,
	`principal_after` integer NOT NULL,
	`gift_after` integer NOT NULL,
	`terminal_id` integer,
	`operator_id` integer,
	`remark` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_balance_member` ON `member_balance_ledger` (`member_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `member_level` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`upgrade_spent` integer,
	`upgrade_points` integer,
	`discount_bp` integer DEFAULT 10000 NOT NULL,
	`use_member_price` integer DEFAULT 1 NOT NULL,
	`birthday_discount_bp` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_level_name_unique` ON `member_level` (`name`);--> statement-breakpoint
CREATE TABLE `member_points_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`biz_type` text NOT NULL,
	`biz_id` text,
	`biz_no` text,
	`points_change` integer NOT NULL,
	`points_after` integer NOT NULL,
	`expire_at` integer,
	`remark` text DEFAULT '' NOT NULL,
	`operator_id` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_points_member` ON `member_points_ledger` (`member_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `member_recharge` (
	`id` text PRIMARY KEY NOT NULL,
	`recharge_no` text NOT NULL,
	`member_id` integer NOT NULL,
	`type` text DEFAULT 'recharge' NOT NULL,
	`principal_amount` integer NOT NULL,
	`gift_amount` integer DEFAULT 0 NOT NULL,
	`pay_method` text NOT NULL,
	`rule_id` integer,
	`shift_id` text,
	`terminal_id` integer,
	`biz_date` text NOT NULL,
	`authorizer_id` integer,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rule_id`) REFERENCES `recharge_rule`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authorizer_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_recharge_recharge_no_unique` ON `member_recharge` (`recharge_no`);--> statement-breakpoint
CREATE INDEX `idx_recharge_member` ON `member_recharge` (`member_id`);--> statement-breakpoint
CREATE INDEX `idx_recharge_shift` ON `member_recharge` (`shift_id`);--> statement-breakpoint
CREATE TABLE `recharge_rule` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`min_amount` integer NOT NULL,
	`gift_amount` integer DEFAULT 0 NOT NULL,
	`gift_points` integer DEFAULT 0 NOT NULL,
	`start_at` integer,
	`end_at` integer,
	`status` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `coupon` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`face_amount` integer NOT NULL,
	`min_amount` integer DEFAULT 0 NOT NULL,
	`valid_from` integer,
	`valid_to` integer,
	`status` text DEFAULT 'unused' NOT NULL,
	`used_order_id` text,
	`used_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coupon_code_unique` ON `coupon` (`code`);--> statement-breakpoint
CREATE TABLE `promotion` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`priority` integer DEFAULT 100 NOT NULL,
	`stack_mode` text DEFAULT 'exclusive' NOT NULL,
	`target_type` text DEFAULT 'all' NOT NULL,
	`target_levels` text,
	`start_at` integer,
	`end_at` integer,
	`weekdays` integer DEFAULT 127 NOT NULL,
	`time_ranges` text,
	`limit_per_order` integer,
	`limit_per_member` integer,
	`print_name` text DEFAULT '' NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_promotion_status` ON `promotion` (`status`,`start_at`,`end_at`);--> statement-breakpoint
CREATE TABLE `promotion_rule` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`promotion_id` integer NOT NULL,
	`tier` integer DEFAULT 1 NOT NULL,
	`threshold_amount` integer,
	`threshold_qty` integer,
	`discount_amount` integer,
	`discount_bp` integer,
	`special_price` integer,
	`gift_sku_id` integer,
	`gift_qty` integer,
	`repeatable` integer DEFAULT 0 NOT NULL,
	`extra` text,
	FOREIGN KEY (`promotion_id`) REFERENCES `promotion`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`gift_sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_promo_rule` ON `promotion_rule` (`promotion_id`);--> statement-breakpoint
CREATE TABLE `promotion_scope` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`promotion_id` integer NOT NULL,
	`scope_type` text NOT NULL,
	`ref_id` integer,
	`group_key` text,
	`qty` integer,
	FOREIGN KEY (`promotion_id`) REFERENCES `promotion`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_promo_scope` ON `promotion_scope` (`promotion_id`);--> statement-breakpoint
CREATE INDEX `idx_promo_scope_ref` ON `promotion_scope` (`scope_type`,`ref_id`);--> statement-breakpoint
CREATE TABLE `credit_account` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`member_id` integer,
	`credit_limit` integer,
	`balance` integer DEFAULT 0 NOT NULL,
	`status` integer DEFAULT 1 NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `credit_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`credit_account_id` integer NOT NULL,
	`biz_type` text NOT NULL,
	`biz_id` text NOT NULL,
	`biz_no` text NOT NULL,
	`amount_change` integer NOT NULL,
	`balance_after` integer NOT NULL,
	`pay_method` text,
	`shift_id` text,
	`remark` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`credit_account_id`) REFERENCES `credit_account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `current_cart` (
	`terminal_id` integer PRIMARY KEY NOT NULL,
	`cashier_id` integer,
	`cart_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `daily_settlement` (
	`id` text PRIMARY KEY NOT NULL,
	`biz_date` text NOT NULL,
	`shift_count` integer NOT NULL,
	`order_count` integer NOT NULL,
	`sales_amount` integer NOT NULL,
	`refund_amount` integer NOT NULL,
	`net_amount` integer NOT NULL,
	`discount_amount` integer NOT NULL,
	`rounding_amount` integer NOT NULL,
	`cost_amount` integer NOT NULL,
	`gross_profit` integer NOT NULL,
	`recharge_amount` integer DEFAULT 0 NOT NULL,
	`cash_diff` integer DEFAULT 0 NOT NULL,
	`summary_json` text,
	`settled_by` integer NOT NULL,
	`settled_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`settled_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_settlement_biz_date_unique` ON `daily_settlement` (`biz_date`);--> statement-breakpoint
CREATE TABLE `pay_method` (
	`code` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`open_drawer` integer DEFAULT 0 NOT NULL,
	`allow_change` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`is_system` integer DEFAULT 0 NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `refund_order` (
	`id` text PRIMARY KEY NOT NULL,
	`refund_no` text NOT NULL,
	`type` text NOT NULL,
	`origin_order_id` text,
	`origin_order_no` text,
	`terminal_id` integer NOT NULL,
	`shift_id` text NOT NULL,
	`cashier_id` integer NOT NULL,
	`authorizer_id` integer,
	`member_id` integer,
	`biz_date` text NOT NULL,
	`total_qty` integer NOT NULL,
	`refund_amount` integer NOT NULL,
	`cost_amount` integer DEFAULT 0 NOT NULL,
	`stock_mode` text DEFAULT 'restock' NOT NULL,
	`points_deducted` integer DEFAULT 0 NOT NULL,
	`reason_code` text DEFAULT '' NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`is_practice` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`origin_order_id`) REFERENCES `sales_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_id`) REFERENCES `shift`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cashier_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authorizer_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `refund_order_refund_no_unique` ON `refund_order` (`refund_no`);--> statement-breakpoint
CREATE INDEX `idx_ro_origin` ON `refund_order` (`origin_order_id`);--> statement-breakpoint
CREATE INDEX `idx_ro_date` ON `refund_order` (`biz_date`);--> statement-breakpoint
CREATE INDEX `idx_ro_shift` ON `refund_order` (`shift_id`);--> statement-breakpoint
CREATE TABLE `refund_order_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`refund_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`origin_item_id` integer,
	`biz_date` text NOT NULL,
	`sku_id` integer,
	`category_id` integer,
	`barcode` text DEFAULT '' NOT NULL,
	`product_name` text NOT NULL,
	`spec_text` text DEFAULT '' NOT NULL,
	`qty` integer NOT NULL,
	`amount` integer NOT NULL,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`cost_amount` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`refund_id`) REFERENCES `refund_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`origin_item_id`) REFERENCES `sales_order_item`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_roi_refund` ON `refund_order_item` (`refund_id`);--> statement-breakpoint
CREATE INDEX `idx_roi_sku` ON `refund_order_item` (`sku_id`,`biz_date`);--> statement-breakpoint
CREATE TABLE `refund_payment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`refund_id` text NOT NULL,
	`pay_method` text NOT NULL,
	`amount` integer NOT NULL,
	`member_id` integer,
	`credit_account_id` integer,
	`biz_date` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`refund_id`) REFERENCES `refund_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pay_method`) REFERENCES `pay_method`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_rp_refund` ON `refund_payment` (`refund_id`);--> statement-breakpoint
CREATE TABLE `sales_order` (
	`id` text PRIMARY KEY NOT NULL,
	`order_no` text NOT NULL,
	`terminal_id` integer NOT NULL,
	`shift_id` text NOT NULL,
	`cashier_id` integer NOT NULL,
	`member_id` integer,
	`member_snapshot` text,
	`biz_date` text NOT NULL,
	`sale_hour` integer NOT NULL,
	`status` text DEFAULT 'completed' NOT NULL,
	`is_practice` integer DEFAULT 0 NOT NULL,
	`line_count` integer NOT NULL,
	`total_qty` integer NOT NULL,
	`original_amount` integer NOT NULL,
	`promo_discount` integer DEFAULT 0 NOT NULL,
	`member_discount` integer DEFAULT 0 NOT NULL,
	`manual_discount` integer DEFAULT 0 NOT NULL,
	`coupon_discount` integer DEFAULT 0 NOT NULL,
	`rounding_amount` integer DEFAULT 0 NOT NULL,
	`payable_amount` integer NOT NULL,
	`paid_amount` integer NOT NULL,
	`change_amount` integer DEFAULT 0 NOT NULL,
	`cost_amount` integer DEFAULT 0 NOT NULL,
	`refunded_amount` integer DEFAULT 0 NOT NULL,
	`points_earned` integer DEFAULT 0 NOT NULL,
	`authorizer_id` integer,
	`print_count` integer DEFAULT 0 NOT NULL,
	`source` text DEFAULT 'local' NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_id`) REFERENCES `shift`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cashier_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authorizer_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sales_order_order_no_unique` ON `sales_order` (`order_no`);--> statement-breakpoint
CREATE INDEX `idx_so_date` ON `sales_order` (`biz_date`,`is_practice`);--> statement-breakpoint
CREATE INDEX `idx_so_terminal_date` ON `sales_order` (`terminal_id`,`biz_date`);--> statement-breakpoint
CREATE INDEX `idx_so_shift` ON `sales_order` (`shift_id`);--> statement-breakpoint
CREATE INDEX `idx_so_member` ON `sales_order` (`member_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_so_cashier` ON `sales_order` (`cashier_id`,`biz_date`);--> statement-breakpoint
CREATE TABLE `sales_order_discount` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` text NOT NULL,
	`source_type` text NOT NULL,
	`promotion_id` integer,
	`name` text NOT NULL,
	`amount` integer NOT NULL,
	`detail` text,
	FOREIGN KEY (`order_id`) REFERENCES `sales_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promotion_id`) REFERENCES `promotion`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_sod_order` ON `sales_order_discount` (`order_id`);--> statement-breakpoint
CREATE INDEX `idx_sod_promo` ON `sales_order_discount` (`promotion_id`);--> statement-breakpoint
CREATE TABLE `sales_order_discount_alloc` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`discount_id` integer NOT NULL,
	`order_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`amount` integer NOT NULL,
	FOREIGN KEY (`discount_id`) REFERENCES `sales_order_discount`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_soda_order` ON `sales_order_discount_alloc` (`order_id`,`line_no`);--> statement-breakpoint
CREATE TABLE `sales_order_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`biz_date` text NOT NULL,
	`sku_id` integer,
	`product_id` integer,
	`category_id` integer,
	`brand_id` integer,
	`barcode` text DEFAULT '' NOT NULL,
	`product_name` text NOT NULL,
	`spec_text` text DEFAULT '' NOT NULL,
	`unit_name` text DEFAULT '' NOT NULL,
	`item_type` text DEFAULT 'normal' NOT NULL,
	`qty` integer NOT NULL,
	`retail_price` integer NOT NULL,
	`sale_price` integer NOT NULL,
	`original_amount` integer NOT NULL,
	`line_discount` integer DEFAULT 0 NOT NULL,
	`alloc_discount` integer DEFAULT 0 NOT NULL,
	`amount` integer NOT NULL,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`cost_amount` integer DEFAULT 0 NOT NULL,
	`is_gift` integer DEFAULT 0 NOT NULL,
	`earn_points` integer DEFAULT 1 NOT NULL,
	`price_changed_by` integer,
	`refunded_qty` integer DEFAULT 0 NOT NULL,
	`refunded_amount` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `sales_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sku_id`) REFERENCES `product_sku`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`price_changed_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_soi_order_line` ON `sales_order_item` (`order_id`,`line_no`);--> statement-breakpoint
CREATE INDEX `idx_soi_sku_date` ON `sales_order_item` (`sku_id`,`biz_date`);--> statement-breakpoint
CREATE INDEX `idx_soi_date_cat` ON `sales_order_item` (`biz_date`,`category_id`);--> statement-breakpoint
CREATE TABLE `sales_payment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` text NOT NULL,
	`pay_method` text NOT NULL,
	`amount` integer NOT NULL,
	`tendered_amount` integer,
	`ref_no` text DEFAULT '' NOT NULL,
	`member_id` integer,
	`points_used` integer,
	`credit_account_id` integer,
	`biz_date` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `sales_order`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pay_method`) REFERENCES `pay_method`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_sp_order` ON `sales_payment` (`order_id`);--> statement-breakpoint
CREATE INDEX `idx_sp_date_method` ON `sales_payment` (`biz_date`,`pay_method`);--> statement-breakpoint
CREATE TABLE `shift` (
	`id` text PRIMARY KEY NOT NULL,
	`shift_no` text NOT NULL,
	`terminal_id` integer NOT NULL,
	`cashier_id` integer NOT NULL,
	`biz_date` text NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`opening_cash` integer DEFAULT 0 NOT NULL,
	`order_count` integer DEFAULT 0 NOT NULL,
	`sales_amount` integer DEFAULT 0 NOT NULL,
	`refund_count` integer DEFAULT 0 NOT NULL,
	`refund_amount` integer DEFAULT 0 NOT NULL,
	`recharge_amount` integer DEFAULT 0 NOT NULL,
	`cash_income` integer DEFAULT 0 NOT NULL,
	`cash_refund` integer DEFAULT 0 NOT NULL,
	`expected_cash` integer,
	`counted_cash` integer,
	`cash_diff` integer,
	`denomination_json` text,
	`daily_settlement_id` text,
	`remark` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cashier_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`daily_settlement_id`) REFERENCES `daily_settlement`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shift_shift_no_unique` ON `shift` (`shift_no`);--> statement-breakpoint
CREATE INDEX `idx_shift_terminal` ON `shift` (`terminal_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_shift_date` ON `shift` (`biz_date`);--> statement-breakpoint
CREATE TABLE `shift_payment_summary` (
	`shift_id` text NOT NULL,
	`pay_method` text NOT NULL,
	`sales_amount` integer DEFAULT 0 NOT NULL,
	`refund_amount` integer DEFAULT 0 NOT NULL,
	`recharge_amount` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`shift_id`, `pay_method`),
	FOREIGN KEY (`shift_id`) REFERENCES `shift`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `suspended_order` (
	`id` text PRIMARY KEY NOT NULL,
	`terminal_id` integer NOT NULL,
	`cashier_id` integer NOT NULL,
	`member_id` integer,
	`total_qty` integer NOT NULL,
	`amount` integer NOT NULL,
	`remark` text DEFAULT '' NOT NULL,
	`cart_json` text NOT NULL,
	`status` text DEFAULT 'suspended' NOT NULL,
	`resumed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cashier_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_suspended` ON `suspended_order` (`terminal_id`,`status`);--> statement-breakpoint
CREATE TABLE `backup_record` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_path` text NOT NULL,
	`file_size` integer,
	`trigger` text NOT NULL,
	`compressed` integer DEFAULT 1 NOT NULL,
	`encrypted` integer DEFAULT 0 NOT NULL,
	`sha256` text,
	`status` text NOT NULL,
	`error` text,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `daily_sales_summary` (
	`biz_date` text NOT NULL,
	`sku_id` integer NOT NULL,
	`category_id` integer,
	`brand_id` integer,
	`sale_qty` integer DEFAULT 0 NOT NULL,
	`sale_amount` integer DEFAULT 0 NOT NULL,
	`sale_cost` integer DEFAULT 0 NOT NULL,
	`discount_amount` integer DEFAULT 0 NOT NULL,
	`refund_qty` integer DEFAULT 0 NOT NULL,
	`refund_amount` integer DEFAULT 0 NOT NULL,
	`refund_cost` integer DEFAULT 0 NOT NULL,
	`order_count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`biz_date`, `sku_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_dss_cat` ON `daily_sales_summary` (`category_id`,`biz_date`);--> statement-breakpoint
CREATE TABLE `doc_sequence` (
	`seq_key` text PRIMARY KEY NOT NULL,
	`current_value` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `operation_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`action` text NOT NULL,
	`module` text NOT NULL,
	`target_type` text,
	`target_id` text,
	`before_value` text,
	`after_value` text,
	`reason` text,
	`operator_id` integer,
	`authorizer_id` integer,
	`terminal_id` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`operator_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authorizer_id`) REFERENCES `employee`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `pos_terminal`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_oplog_time` ON `operation_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_oplog_action` ON `operation_log` (`action`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_oplog_operator` ON `operation_log` (`operator_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `print_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_type` text NOT NULL,
	`ref_id` text,
	`is_reprint` integer DEFAULT 0 NOT NULL,
	`printer` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`operator_id` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`retries` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_sync_entity` ON `sync_outbox` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `system_setting` (
	`key` text NOT NULL,
	`scope_terminal_id` integer DEFAULT 0 NOT NULL,
	`value` text NOT NULL,
	`updated_by` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`key`, `scope_terminal_id`)
);
