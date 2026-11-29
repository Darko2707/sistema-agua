DROP INDEX IF EXISTS "uq_cargos_servicios_mp_payment_id";
CREATE INDEX IF NOT EXISTS "idx_cargos_servicios_mp_payment_id" ON "cargos_servicios" ("mercado_pago_payment_id") WHERE "mercado_pago_payment_id" IS NOT NULL;
