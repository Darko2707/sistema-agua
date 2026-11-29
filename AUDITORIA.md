# Auditoría técnica — sistema de gestión de agua

Fecha: 2026-11-27

## Metodología y alcance verificado

Se revisaron los route handlers, routers tRPC, autenticación Better Auth, esquema y migraciones Drizzle, repositorios de pagos/tickets, integración Mercado Pago, controles de carga de archivos, `proxy.ts`, cabeceras, límites de tasa y worker desplegable. También se revisaron las pruebas existentes relativas a seguridad, pagos, tickets, cron y concurrencia. Los hallazgos se sustentan en inspección estática; no se ejecutaron migraciones ni se usaron credenciales o servicios de producción.

No se encontró BullMQ en las dependencias ni en el código (`workers/push.ts` implementa un sondeo transaccional de outbox, no una cola BullMQ). Por tanto, no hay conexiones Redis/BullMQ ni políticas de reintento BullMQ que auditar: la disponibilidad de ese worker se documenta como riesgo operativo abajo.

## Hallazgos

| ID | Severidad | Ubicación | Descripción | Corrección propuesta / estado |
| --- | --- | --- | --- | --- |
| SEC-01 | Alta | `app/api/mercadopago/checkout-combinado/route.ts:147` | El checkout combinado muta estado (crea cargos pendientes e intenciones) con sesión, pero no valida `Origin`. El checkout de agua sí lo hace. La cookie `SameSite=Lax` reduce el vector desde sitios externos, pero no sustituye una defensa explícita para una mutación financiera. | **Corregido:** aplicar validación de origen permitida y responder 403 antes de leer sesión o cuerpo. |
| SEC-02 | Alta | `app/api/mercadopago/servicios/checkout/route.ts:19` | El checkout individual de servicios tampoco valida `Origin`. Además usa el id de cuenta en texto claro como clave Redis, mientras otras rutas usan HMAC. | **Corregido:** misma validación de origen y `opaqueRateLimitKey`. |
| SEC-05 | Alta | `app/api/upload/route.ts:44` | `POST /api/upload` es una mutación autenticada por cookie (subida de comprobantes/evidencias) y no validaba `Origin` antes de leer la sesión ni procesar el `FormData`. | **Corregido:** validar `isTrustedMutationOrigin(req)` y responder `403` (`SISCO-403`) antes de leer sesión o cuerpo, con prueba negativa en `tests/security.spec.ts`. |
| REL-01 | Media | `workers/push.ts:1-82` | El worker captura errores por ciclo y continúa, pero no disponía de backoff, readiness/liveness ni alarma fuera de stdout. | **Corregido (healthcheck + backoff):** se implementó backoff exponencial ante fallos consecutivos (`POLL_MS` hasta `WORKER_MAX_BACKOFF_MS`) y servidor HTTP `/health` en `PORT || 8080` (`200 OK` sano, `503` si `consecutiveFailures >= WORKER_FAILURE_THRESHOLD`). |
| REL-02 | Media | `app/api/mercadopago/servicios/checkout/route.ts:78-137` | La creación de preferencia Mercado Pago no tenía `try/catch`, clasificación del error ni `correlationId`, a diferencia de los otros checkouts. | **Corregido:** envuelta creación de preferencia en `try/catch` con `extractMercadoPagoError`, `logger.error`, validación de URL (`502` `SISCO-301`) y `correlationId` homologado. |
| DATA-01 | Media | `app/api/mercadopago/checkout-combinado/route.ts:55-430` | La creación de cargos futuros ocurría antes de persistir la intención y crear la preferencia, pudiendo dejar cargos pendientes sin intención activa si fallaba Mercado Pago. | **Corregido:** se rastrean los IDs recién insertados (`createdFutureCargoIds`) y se ejecuta `rollbackCreatedFutureCargos` (eliminación de esos cargos pendientes) ante cualquier fallo de validación, persistencia de intención o preferencia en Mercado Pago, validado en `tests/api/checkout-combinado.test.ts`. |
| DATA-02 | Media | `db/schema.ts` y `db/migrations/0058_perfiles_servicios_unique.sql` | Hay controles de unicidad e integridad para pagos/cargos e índices de consultas frecuentes; no se detectó SQL interpolado inseguro. Aun así, la cobertura de índices sólo se validó estáticamente: no hay planes `EXPLAIN ANALYZE` representativos de producción. | No se modifica: capturar consultas reales y generar migración sólo con evidencia de cardinalidad/planes. |
| SEC-03 | Baja | `next.config.ts:14-31` | `img-src` permitía `https:` genérico, `script-src` no acotaba explícitamente orígenes de Mercado Pago y `frame-ancestors` permitía `'self'`. | **Corregido (endurecido):** `script-src` acotado a `'self' 'unsafe-inline' https://sdk.mercadopago.com https://http2.mlstatic.com` (manteniendo compatibilidad con SSG de Next.js 16 y SDK de Mercado Pago, sin romper hidratación estática), `img-src` y `connect-src` acotados a Vercel Blob/Mercado Pago/MercadoLibre/Sentry, y `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`. |
| SEC-04 | Baja | `lib/auth.ts:20-50,150-185`, `lib/session.ts:22-25` | La política de sesión no diferenciaba expiración entre cuentas administrativas y residentes. | **Corregido:** expiración reducida a **12 horas** (`43200` s) para roles privilegiados (`admin`, `representante`, `tesorera`) con revocación en PostgreSQL y redirección a `/login?motivo=sesion_expirada` en `requireSession`, frente a **7 días** para `residente`, manteniendo el control de sesión única (`HU-S4-01`), validado en `tests/server/session-single-active.test.ts`. |
| MAINT-01 | Baja | `server/routers/reportes.ts:668,681`; `server/services/excel-reportes.ts:40-41` | Persistían `z.any()` en fechas de ingresos descontinuados y un cast `any` en `ExcelJS.Workbook.addImage`. | **Corregido:** reemplazado `z.any()` por `z.union([z.string(), z.date()]).optional()` y el cast `any` por `Parameters<ExcelJS.Workbook['addImage']>[0]['buffer']`. También se resolvió `@typescript-eslint/no-require-imports` en `scripts/prebuild.js`. |

## Controles confirmados

- Better Auth invalida sesiones previas en creación de sesión, comprueba usuario no eliminado/tenant activo y configura expiración explícita; los procedimientos protegidos verifican sesión, tenant activo y roles.
- Corte y reconexión se encuentran detrás de `operationalRoleProcedure`/guards de rol y los handlers aplican transacciones/bloqueos en operaciones de pago y órdenes.
- Los procedimientos públicos encontrados tienen propósito limitado: verificación pública de folio, listado público de tenants y recuperación de acceso; las mutaciones públicas usan Zod y límites de tasa. Los procedimientos con entrada encontrados en routers auditados usan Zod.
- Los SQL raw encontrados emplean templates parametrizados de Drizzle; los flujos críticos de pagos emplean transacciones, `FOR UPDATE`, locks asesores y referencias/idempotency keys.
- El webhook Mercado Pago exige secreto y firma, valida consistencia de identificadores y vuelve a consultar el pago con Mercado Pago antes de acreditar. No confía en importes del cliente.
- Los tickets usan folios validados, autorización por dueño/representante/admin, almacenamiento privado y respuestas sin caché. Las referencias de checkout se derivan de SHA-256 y las cargas usan UUID y validación de firma binaria.

## Auditoría de dependencias (`package-lock.json`)

- Se ejecutó `npm audit fix` (sin `--force`), actualizando `package-lock.json` y resolviendo las vulnerabilidades altas en `undici` (además de parches previos en Better Auth, Sentry y Zod).
- `@vercel/blob` se encuentra en `2.9.0` (última versión estable oficial disponible en npm; no existe una versión superior a `2.9.0`). No se ejecuta `npm audit fix --force` porque degradaría `@vercel/blob` a `2.4.0`. En `npm audit --omit=dev --audit-level=high` persisten **11 vulnerabilidades (7 moderadas, 4 altas)** asociadas a `zod <4.6.6` transitivo bajo `@vercel/cli-config` -> `@vercel/oidc` -> `@vercel/blob`, documentadas como **riesgo aceptado y monitoreado**.

## Validación tras cambios

- `npx tsc --noEmit`: sin errores.
- `git diff --check`: sin errores de formato.
- `npm test`: **80 archivos de prueba / 741 pruebas pasando** en Vitest (más **19 pruebas E2E** en Playwright = **760 pruebas totales** al 100%; ver también [AUDITORIA_PAGOS.md](file:///C:/src/sistema-agua/AUDITORIA_PAGOS.md)).
- `npm run lint`: **0 errores** (19 warnings).
- `npm run build` (`next build --webpack`, `cpus: 1`): exitoso.
- No se generaron ni ejecutaron migraciones de base de datos en esta auditoría.
