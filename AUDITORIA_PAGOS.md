# Auditoría de Seguridad e Integridad — Subsistema de Pagos (SISCO)

Fecha: 2026-11-28  
Alcance: Checkouts de Mercado Pago (`agua`, `servicios`, `checkout-combinado`), webhook y retorno de Mercado Pago, pagos manuales (Tesorería / Admin), comprobantes de transferencia, donativos, esquema SQL/migraciones y repositorios de pagos.

---

## Resumen de hallazgos

| ID | Severidad | Ubicación | Descripción | Estado |
| --- | --- | --- | --- | --- |
| PAY-01 | Alta | `db/schema.ts`, `db/migrations/0064_cargos_servicios_mp_payment_id_idx.sql`, `src/infrastructure/mercadopago/combined-service-cargo-payment.ts` | `cargos_servicios` tenía un índice único parcial `uq_cargos_servicios_mp_payment_id` sobre `(mercado_pago_payment_id)`, pero el checkout combinado (`mixto`) acredita múltiples `cargos_servicios` con el mismo `paymentId` en una sola transacción, provocando error PostgreSQL `23505` al acreditar 2+ servicios. | **Corregido:** se reemplaza por índice parcial no único `idx_cargos_servicios_mp_payment_id` manteniendo la unicidad del `paymentId` a nivel de intención en `uq_mp_payment_intents_payment_id` y `uq_cargos_servicio_periodo`. |
| PAY-02 | Media | `app/api/mercadopago/checkout/route.ts` | Validación de origen propia (`ALLOWED_ORIGINS`) distinta a la utilidad compartida `isTrustedMutationOrigin` usada en `checkout-combinado` y `servicios/checkout`. | **Homologado:** se reemplaza por `isTrustedMutationOrigin(request)` de `lib/request-security.ts`. |
| PAY-03 | Media | `server/routers/pagos.ts` (`aprobarComprobante`) | Lectura inicial `findComprobanteForAprobacion` fuera de la transacción (TOCTOU benigno: la transición real ocurre dentro de `createManualBatchWithLock` con `UPDATE ... WHERE estado='pendiente_validacion'`). | **Documentado:** la guarda atómica en BD rechaza la segunda petición concurrente con `CONFLICT`. |
| PAY-04 | Baja | `server/routers/pagos.ts` (`registrarComprobanteTransferencia`) | El residente envía `input.monto` al subir un comprobante de transferencia. | **Documentado (por diseño):** representa el importe declarado en el comprobante; al aprobar, Tesorería/Admin recalcula los montos reales desde la configuración de BD (`calcularMontoServicio`). |

---

## Controles verificados (evidencia en código)

1. **Firma HMAC y verificación con Mercado Pago (`app/api/mercadopago/webhook/route.ts`, `src/infrastructure/mercadopago/payment-verification.ts`):**
   - El webhook valida la firma `x-signature` mediante `WebhookSignatureValidator.validate()` con tolerancia de 300 segundos (`MP_WEBHOOK_SECRET` obligatorio).
   - Antes de acreditar, `fetchVerifiedMercadoPagoPayment`, `processServiceCargoPayment` y `processCombinedServiceCargos` consultan el pago directamente en la API de Mercado Pago usando las credenciales del fraccionamiento, validan `status === 'approved'`, `currency_id === 'MXN'`, `collector_id`, `external_reference` y comparan `transaction_amount` en centavos contra el total congelado de la intención (`mercado_pago_payment_intents`).
2. **Idempotencia y control de concurrencia (`drizzle-pago.repository.ts`, `service-cargo-payment.ts`, `combined-service-cargo-payment.ts`):**
   - Todas las acreditaciones de Mercado Pago ejecutan `SELECT pg_advisory_xact_lock(hashtextextended(paymentId, 0))` y `SELECT ... FOR UPDATE` sobre la intención (`mercado_pago_payment_intents`), el perfil (`perfiles_residente`) o los cargos (`cargos_servicios`) dentro de `db.transaction`.
   - `pagos` posee índice único parcial `idx_pagos_pagado_por_mes` sobre `(perfil_id, mes, anio) WHERE estado = 'pagado'` y `folio.unique()`.
   - `cargos_servicios` posee índice único `uq_cargos_servicio_periodo` sobre `(perfil_id, fraccionamiento_servicio_id, mes, anio)` y `folio.unique()`.
   - `tickets` posee `uq_tickets_pago_id`, `uq_tickets_cargo_servicio_id`, `folio.unique()` y restricción `CHECK` de exclusión mutua (`chk_ticket_referencia_tipo`).
   - `mercado_pago_payment_intents` posee clave primaria en `external_reference`, `uq_mp_payment_intents_payment_id` sobre `mercado_pago_payment_id IS NOT NULL` y restricciones `CHECK` de formato y atomicidad de consumo.
3. **Aprobación atómica de comprobantes (`server/routers/pagos.ts`, `drizzle-pago.repository.ts`):**
   - `createManualBatchWithLock` ejecuta el `UPDATE comprobantes_transferencia SET estado = 'aprobado' ... WHERE id = ... AND fraccionamiento_id = ... AND estado = 'pendiente_validacion' RETURNING id` dentro de la misma transacción que crea los `pagos`, `tickets` y registros de `auditoria`. Ante dos aprobaciones simultáneas, la segunda recibe `undefined` y lanza `TRPCError({ code: 'CONFLICT' })`.
4. **Integridad de montos y aislamiento Multi-Tenant:**
   - Los checkouts (`checkout`, `servicios/checkout`, `checkout-combinado`), pagos manuales (`registrarManualTesorera`, `registrarRetroactivo`, `aprobarComprobante`) y donativos (`donativosRouter.generar`) recalculan los montos estrictamente en servidor desde `fraccionamientos` / `fraccionamiento_servicios` / `cargos_servicios` y validan pertenencia al `fraccionamientoId` del usuario o perfil.
   - En `checkout-combinado/route.ts`, ante fallo de creación de preferencia en Mercado Pago, `rollbackCreatedFutureCargos()` elimina los cargos futuros recién insertados en la misma solicitud.

---

## Pruebas automatizadas agregadas y verificadas

- `tests/payments/payment-idempotency.test.ts`:
  - **Doble webhook paralelo (`processServiceCargoPayment`):** dos llamadas concurrentes con el mismo `paymentId` producen 1 acreditación (`alreadyProcessed: false`), 1 respuesta idempotente (`alreadyProcessed: true`) y 1 solo ticket.
  - **Doble aprobación paralela (`pagosRouter.aprobarComprobante`):** dos llamadas concurrentes por Tesorería producen exactamente 1 éxito, 1 rechazo `CONFLICT` y 1 solo lote de pagos.
  - **Manipulación de montos en checkout (`POST /api/mercadopago/checkout`):** el endpoint ignora `monto`, `total` y `unit_price` enviados por el cliente y crea la preferencia con el importe recalculado en servidor (`120.91` para `montoMensual = 100.00`).
- `tests/api/checkout-combinado.test.ts`: verifica el rollback de cargos futuros cuando falla la creación de preferencia en Mercado Pago.
- `tests/schema-migrations-integrity.test.ts`: valida la integridad del esquema Drizzle y migraciones.

---

## Resultados de validación

- `npx tsc --noEmit`: **OK** (0 errores).
- `npm run lint`: **OK** (0 errores; 18 advertencias preexistentes en componentes de UI, 0 en los archivos auditados/nuevos).
- `npm test`: **OK** (80 archivos de prueba, 737 pruebas aprobadas).
- `npm run build` (`next build --webpack`, `cpus: 1`): **OK** (compilación y prerenderización de 38 páginas estáticas completada sin errores).
