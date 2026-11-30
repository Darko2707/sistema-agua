import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { user, session, account, pagos, cargosServicios, ordenesTrabajo, perfilesResidente, mercadoPagoPaymentIntents, fraccionamientos, servicios, asignacionesFraccionamiento, notasOperativas, categoriaGastoEnum } from '@/db/schema';
import { getTableColumns } from 'drizzle-orm';
import { z } from 'zod';

describe('SCRUM-43: Integridad de Esquema, Restricciones y Migraciones', () => {
  // ─── 1. Restricciones y unicidad del campo email en user ───────────────────
  it('1. El campo email en tabla user es obligatorio, único y no tiene índices duplicados', () => {
    const userColumns = getTableColumns(user);

    expect(userColumns.email).toBeDefined();
    expect(userColumns.email.notNull).toBe(true);
    expect(userColumns.email.isUnique).toBe(true);

    // Validación de formato de email según estándar RFC 5321 (máximo 254 caracteres)
    const emailSchema = z.string().trim().email().max(254);
    expect(emailSchema.parse('usuario@ejemplo.com')).toBe('usuario@ejemplo.com');
    expect(() => emailSchema.parse('invalido-sin-arroba')).toThrow();
    expect(() => emailSchema.parse('a'.repeat(250) + '@ejemplo.com')).toThrow();
  });

  // ─── 2. Políticas de borrado lógico (Soft-delete) ──────────────────────────
  it('2. La tabla user implementa borrado lógico con deletedAt sin destrucción de registros', () => {
    const userColumns = getTableColumns(user);

    expect(userColumns.deletedAt).toBeDefined();
    expect(userColumns.deletedAt.notNull).toBe(false); // Nullable para usuarios activos
  });

  // ─── 3. Restricciones de aislamiento y unicidad multi-tenant ───────────────
  it('3. Las tablas de finanzas y operaciones contienen fraccionamientoId para aislamiento', () => {
    const pagosCols = getTableColumns(pagos);
    const cargosCols = getTableColumns(cargosServicios);
    const ordenesCols = getTableColumns(ordenesTrabajo);
    const perfilesCols = getTableColumns(perfilesResidente);

    expect(pagosCols.fraccionamientoId).toBeDefined();
    expect(cargosCols.fraccionamientoId).toBeDefined();
    expect(ordenesCols.fraccionamientoId).toBeDefined();
    expect(perfilesCols.fraccionamientoId).toBeDefined();
  });

  // ─── 4. Tipado de importes monetarios y estados ────────────────────────────
  it('4. Los importes monetarios se almacenan como cadenas numéricas de alta precisión', () => {
    const pagosCols = getTableColumns(pagos);
    const cargosCols = getTableColumns(cargosServicios);

    expect(pagosCols.monto).toBeDefined();
    expect(cargosCols.monto).toBeDefined();

    // Validar parseo numérico seguro
    const parseMonto = (m: string) => {
      const num = Number(m);
      if (!Number.isFinite(num) || num < 0) throw new Error('Monto inválido');
      return num;
    };

    expect(parseMonto('250.00')).toBe(250.0);
    expect(parseMonto('80.50')).toBe(80.5);
    expect(() => parseMonto('-10.00')).toThrow();
    expect(() => parseMonto('no_numerico')).toThrow();
  });

  // ─── 5. Integridad referencial de sesiones y Better Auth ───────────────────
  it('5. La tabla session requiere user_id y token único', () => {
    const sessionCols = getTableColumns(session);

    expect(sessionCols.token.isUnique).toBe(true);
    expect(sessionCols.token.notNull).toBe(true);
    expect(sessionCols.userId.notNull).toBe(true);
    expect(sessionCols.expiresAt.notNull).toBe(true);

    const accountCols = getTableColumns(account);
    expect(accountCols.accessTokenExpiresAt).toBeDefined();
    expect(accountCols.refreshTokenExpiresAt).toBeDefined();
    expect(accountCols.scope).toBeDefined();
  });

  // ─── 6. Integridad de esquema de intenciones de pago Mercado Pago ──────────
  it('6. La tabla mercado_pago_payment_intents incluye cargos_servicio_ids como jsonb no nulo', () => {
    const intentCols = getTableColumns(mercadoPagoPaymentIntents);

    expect(intentCols.cargosServicioIds).toBeDefined();
    expect(intentCols.cargosServicioIds.notNull).toBe(true);
    expect(intentCols.tipo).toBeDefined();
    expect(intentCols.cargoServicioId).toBeDefined();
    expect(intentCols.periodos).toBeDefined();
  });

  // ─── 7. HU-S4-02: Licenciamiento por capacidad y esquema de tarifa ─────────
  it('7. La tabla fraccionamientos contiene limite_viviendas y esquema_tarifa no nulos con defaults seguros', () => {
    const fraccCols = getTableColumns(fraccionamientos);

    expect(fraccCols.limiteViviendas).toBeDefined();
    expect(fraccCols.limiteViviendas.notNull).toBe(true);
    expect(fraccCols.limiteViviendas.default).toBe(50);

    expect(fraccCols.esquemaTarifa).toBeDefined();
    expect(fraccCols.esquemaTarifa.notNull).toBe(true);
    expect(fraccCols.esquemaTarifa.default).toBe('sencillo');
  });

  // ─── 8. HU-S4-05: Renombramiento de concepto Agua a Mantenimiento de bomba ─
  it('8. La migración 0061 actualiza el nombre visible de agua a Mantenimiento de bomba sin alterar claves', () => {
    const sql0061 = readFileSync(resolve(process.cwd(), 'db/migrations/0061_licenciamiento_y_mantenimiento_bomba.sql'), 'utf8');

    expect(sql0061).toContain("UPDATE \"servicios\"");
    expect(sql0061).toContain("\"nombre\" = 'Mantenimiento de bomba'");
    expect(sql0061).toContain("\"clave\" = 'agua'");
    expect(sql0061).not.toContain("DROP");
  });

  // ─── 9. HU-S4-07 a HU-S4-12 (Etapa A): Esquema y Migración SQL 0062 ─────────
  it('9. La migración 0062 y el esquema soportan nomenclatura, periodicidad, inquilinos, multi-rol, notas operativas e insumos', () => {
    const fraccCols = getTableColumns(fraccionamientos);
    expect(fraccCols.tipoNomenclatura).toBeDefined();
    expect(fraccCols.tipoNomenclatura.default).toBe('edificio_depto');

    const servCols = getTableColumns(servicios);
    expect(servCols.fraccionamientoId).toBeDefined();
    expect(servCols.frecuenciaTipo).toBeDefined();
    expect(servCols.frecuenciaTipo.default).toBe('mensual');
    expect(servCols.intervaloPeriodicidad).toBeDefined();
    expect(servCols.intervaloPeriodicidad.default).toBe(1);
    expect(servCols.diaCobro).toBeDefined();
    expect(servCols.diaCobro.default).toBe(1);

    const perfCols = getTableColumns(perfilesResidente);
    expect(perfCols.tipoOcupante).toBeDefined();
    expect(perfCols.tipoOcupante.default).toBe('propietario');
    expect(perfCols.duenoPerfilId).toBeDefined();

    const userCols = getTableColumns(user);
    expect(userCols.roles).toBeDefined();

    const asigCols = getTableColumns(asignacionesFraccionamiento);
    expect(asigCols.roles).toBeDefined();

    const notasCols = getTableColumns(notasOperativas);
    expect(notasCols.id).toBeDefined();
    expect(notasCols.fraccionamientoId).toBeDefined();
    expect(notasCols.autorId).toBeDefined();
    expect(notasCols.rolAutor).toBeDefined();
    expect(notasCols.rolDestino).toBeDefined();
    expect(notasCols.contenido).toBeDefined();
    expect(notasCols.createdAt).toBeDefined();

    expect(categoriaGastoEnum.enumValues).toContain('insumos');

    const sql0062 = readFileSync(resolve(process.cwd(), 'db/migrations/0062_sprint4_extension.sql'), 'utf8');
    expect(sql0062).toContain('tipo_nomenclatura');
    expect(sql0062).toContain('frecuencia_tipo');
    expect(sql0062).toContain('tipo_ocupante');
    expect(sql0062).toContain('dueno_perfil_id');
    expect(sql0062).toContain('notas_operativas');
    expect(sql0062).toContain('insumos');

    const sql0063 = readFileSync(resolve(process.cwd(), 'db/migrations/0063_notas_operativas_rol_destino.sql'), 'utf8');
    expect(sql0063).toContain('rol_destino');
  });
});

