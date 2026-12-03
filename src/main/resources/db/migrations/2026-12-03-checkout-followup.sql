SET NAMES utf8mb4;
-- Applies after 2026-11-15-checkout.sql. Existing settlement JSON and coupon bindings remain unchanged.
SET @ddl=IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='tb_checkout_bill' AND column_name='partial_refunded')=0,'ALTER TABLE tb_checkout_bill ADD COLUMN partial_refunded BIGINT NOT NULL DEFAULT 0','SELECT 1');
PREPARE checkout_followup FROM @ddl; EXECUTE checkout_followup; DEALLOCATE PREPARE checkout_followup;

-- A voucher order still binds at most once (order_id remains the primary key); bills may bind several.
SET @ddl=IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='tb_checkout_voucher_use' AND index_name='idx_checkout_bill_voucher')=0,'ALTER TABLE tb_checkout_voucher_use ADD INDEX idx_checkout_bill_voucher(bill_id)','SELECT 1');
PREPARE checkout_followup FROM @ddl; EXECUTE checkout_followup; DEALLOCATE PREPARE checkout_followup;
SET @ddl=IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='tb_checkout_voucher_use' AND index_name='uk_checkout_bill_voucher')>0,'ALTER TABLE tb_checkout_voucher_use DROP INDEX uk_checkout_bill_voucher','SELECT 1');
PREPARE checkout_followup FROM @ddl; EXECUTE checkout_followup; DEALLOCATE PREPARE checkout_followup;

CREATE TABLE IF NOT EXISTS tb_checkout_refund (
 bill_id BIGINT NOT NULL, request_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 actor_user_id BIGINT NOT NULL, amount BIGINT NOT NULL,
 reason VARCHAR(255) NOT NULL, created_at DATETIME(6) NOT NULL,
 PRIMARY KEY(bill_id,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
