import { beforeEach, describe, expect, it, vi } from 'vitest';

const CARGO_ID = '11111111-1111-4111-8111-111111111111';
const PERFIL_ID = '22222222-2222-4222-8222-222222222222';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';
const COMPROBANTE_ID = '44444444-4444-4444-8444-444444444444';
const PAYMENT_ID = '999888777666';
const REFERENCE = `serv_${CARGO_ID}`;

const state = vi.hoisted(() => ({
  cargoEstado: 'pendiente' as 'pendiente' | 'pagado',
  cargoPaymentId: null as string | null,
  ticketCount: 0,
  txSelectCall: 0,
  lockChain: Promise.resolve(),
  comprobanteEstado: 'pendiente_validacion' as 'pendiente_validacion' | 'aprobado',
  pagosRegistrados: 0,
  txMutex: Promise.resolve(),
  mockPreferenceCreate: vi.fn(async (_arg: { body: { items: Array<{ unit_price: number }> } }) => ({
    init_point: 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=123',
  })),
}));

function makeSelectChain(rowsFn: () => unknown[]) {
  const result = async () => rowsFn();
  const chain = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    leftJoin: vi.fn(),
    where: vi.fn(),
    limit: vi.fn(result),
    then: (onFulfilled: (v: unknown[]) => unknown, onRejected?: (e: unknown) => unknown) =>
      result().then(onFulfilled, onRejected),
  };
  chain.from.mockReturnValue(chain);
  chain.innerJoin.mockReturnValue(chain);
  chain.leftJoin.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  return chain;
}

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('@/lib/auth', () => ({
  auth: {
    api: {
      getSession: vi.fn(async () => ({
        user: { id: 'user-1', email: 'res@sisco.test', name: 'Residente' },
      })),
    },
  },
}));
vi.mock('@/lib/ratelimit', () => ({
  checkoutAccountLimiter: { limit: vi.fn(async () => ({ success: true })) },
}));
vi.mock('@/lib/crypto', () => ({ decryptTokenSafe: vi.fn(() => 'dec-token') }));
vi.mock('@/lib/mercadopago', () => ({
  createMercadoPagoClients: vi.fn(() => ({
    preferenceClient: { create: state.mockPreferenceCreate },
    paymentClient: {
      get: vi.fn(async () => ({
        id: PAYMENT_ID,
        external_reference: REFERENCE,
        status: 'approved',
        currency_id: 'MXN',
        transaction_amount: 250,
      })),
    },
  })),
  extractMercadoPagoError: vi.fn(),
}));
vi.mock('@/src/infrastructure/mercadopago/payment-intent', () => ({
  findMercadoPagoPaymentIntent: vi.fn(async () => null),
  persistMercadoPagoPaymentIntent: vi.fn(async () => undefined),
}));
vi.mock('@/lib/push-dispatcher', () => ({
  dispatchPendingPushNotifications: vi.fn(async () => undefined),
  schedulePushDispatch: vi.fn(),
}));
vi.mock('@/workers/push-dispatch', () => ({
  schedulePushDispatch: vi.fn(),
  scheduleTransferPushDispatch: vi.fn(),
}));
vi.mock('@/src/infrastructure/db/services/subscription.service', () => ({
  subscriptionService: { requireOperational: vi.fn(async () => undefined) },
}));
vi.mock('@/db', () => ({
  db: {
    query: { pagos: { findMany: vi.fn(async () => []) } },
    select: vi.fn((cols?: Record<string, unknown>) => {
      if (cols && 'activo' in cols && 'montoMensual' in cols) {
        return makeSelectChain(() => [{
          activo: true,
          montoMensual: '100.00',
          montoReconexion: '300.00',
          accessToken: 'enc-token',
          collectorId: 'col-1',
        }]);
      }
      if (cols && 'activo' in cols) {
        return makeSelectChain(() => [{ activo: true }]);
      }
      if (cols && 'mes' in cols && 'anio' in cols) {
        return makeSelectChain(() => []);
      }
      return makeSelectChain(() => [{
        cargo: {
          id: CARGO_ID,
          perfilId: PERFIL_ID,
          fraccionamientoId: TENANT_ID,
          mes: 11,
          anio: 2026,
          monto: '250.00',
          estado: state.cargoEstado,
          mercadoPagoPaymentId: state.cargoPaymentId,
        },
        perfil: { id: PERFIL_ID, fraccionamientoId: TENANT_ID },
        fraccionamiento: { id: TENANT_ID, representanteId: 'rep-1' },
        servicio: 'vigilancia',
        accessToken: 'enc-token',
        collectorId: null,
      }]);
    }),
    insert: vi.fn(() => ({ values: vi.fn() })),
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      const run = state.lockChain.then(async () => {
        state.txSelectCall = 0;
        const tx = {
          execute: vi.fn(async () => undefined),
          select: vi.fn(() => {
            state.txSelectCall += 1;
            if (state.txSelectCall === 1) {
              return makeSelectChain(() => (state.cargoPaymentId ? [{ id: CARGO_ID }] : []));
            }
            return makeSelectChain(() => [{
              estado: state.cargoEstado,
              mercadoPagoPaymentId: state.cargoPaymentId,
            }]);
          }),
          update: vi.fn(() => ({
            set: vi.fn((vals: { estado?: 'pagado'; mercadoPagoPaymentId?: string }) => ({
              where: vi.fn(() => ({
                returning: vi.fn(async () => {
                  if (state.cargoEstado !== 'pendiente') return [];
                  state.cargoEstado = vals.estado ?? 'pagado';
                  state.cargoPaymentId = vals.mercadoPagoPaymentId ?? null;
                  return [{ id: CARGO_ID }];
                }),
              })),
            })),
          })),
          insert: vi.fn(() => ({
            values: vi.fn(async (val: { tipo?: string }) => {
              if (val && val.tipo === 'servicio') {
                state.ticketCount += 1;
              }
            }),
          })),
        };
        return cb(tx);
      });
      state.lockChain = run.then(() => undefined, () => undefined);
      return run;
    }),
  },
}));
vi.mock('@/src/infrastructure/db/repositories', () => ({
  pagoRepo: {
    findComprobanteForAprobacion: vi.fn(async () => ({
      id: COMPROBANTE_ID,
      perfilId: PERFIL_ID,
      fraccionamientoId: TENANT_ID,
      estado: 'pendiente_validacion',
      metadatos: { meses: [{ mes: 11, anio: 2026 }] },
    })),
    findFraccionamientoForCobro: vi.fn(async () => ({
      id: TENANT_ID,
      representanteId: 'rep-1',
      montoMensual: '100.00',
      montoReconexion: '300.00',
    })),
    createManualBatchWithLock: vi.fn(async (input: { pagos: unknown[] }) => {
      const run = state.txMutex.then(async () => {
        if (state.comprobanteEstado !== 'pendiente_validacion') {
          const { TRPCError } = await import('@trpc/server');
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'El comprobante ya fue revisado por otra solicitud',
          });
        }
        state.comprobanteEstado = 'aprobado';
        state.pagosRegistrados += input.pagos.length;
        return {
          pagos: [{ id: 'pago-1', folio: 'FOLIO-1', monto: '100.00' }],
          omitidos: [],
        };
      });
      state.txMutex = run.then(() => undefined, () => undefined);
      return run;
    }),
    registrarCargosObligatoriosManuales: vi.fn(async () => ({ cargos: 0, monto: 0, folios: [] })),
  },
  residenteRepo: {
    findById: vi.fn(async () => ({
      id: PERFIL_ID,
      userId: 'user-res-1',
      fraccionamientoId: TENANT_ID,
      estadoAgua: 'activo',
    })),
    findByUserIdWithPaymentConfig: vi.fn(async () => ({
      id: PERFIL_ID,
      userId: 'user-1',
      fraccionamientoId: TENANT_ID,
      estadoAgua: 'activo',
      tenencia: 'propietario',
      responsableCargos: true,
    })),
    findWaterServiceConfig: vi.fn(async () => null),
  },
  corteRepo: {},
  ticketRepo: {},
  reporteRepo: {},
  fraccionamientoRepo: {},
  servicioRepo: {},
  donativoRepo: {},
}));

import { processServiceCargoPayment } from '@/src/infrastructure/mercadopago/service-cargo-payment';
import { pagosRouter } from '@/server/routers/pagos';
import { POST as checkoutPost } from '@/app/api/mercadopago/checkout/route';

beforeEach(() => {
  vi.clearAllMocks();
  state.cargoEstado = 'pendiente';
  state.cargoPaymentId = null;
  state.ticketCount = 0;
  state.txSelectCall = 0;
  state.lockChain = Promise.resolve();
  state.comprobanteEstado = 'pendiente_validacion';
  state.pagosRegistrados = 0;
  state.txMutex = Promise.resolve();
});

describe('Idempotencia y concurrencia en pagos', () => {
  it('doble webhook paralelo con el mismo paymentId acredita una sola vez sin duplicar tickets', async () => {
    const [r1, r2] = await Promise.all([
      processServiceCargoPayment({ reference: REFERENCE, paymentId: PAYMENT_ID }),
      processServiceCargoPayment({ reference: REFERENCE, paymentId: PAYMENT_ID }),
    ]);

    const results = [r1, r2];
    expect(results.filter(r => r.alreadyProcessed === false)).toHaveLength(1);
    expect(results.filter(r => r.alreadyProcessed === true)).toHaveLength(1);
    expect(state.ticketCount).toBe(1);
    expect(state.cargoEstado).toBe('pagado');
  });

  it('doble aprobación paralela de comprobante solo permite 1 éxito y rechaza la segunda con CONFLICT', async () => {
    const caller1 = pagosRouter.createCaller({
      user: { id: 'tesorera-1', role: 'tesorera', roles: ['tesorera'], fraccionamientoId: TENANT_ID },
      session: { id: 's1' },
    } as never);
    const caller2 = pagosRouter.createCaller({
      user: { id: 'tesorera-2', role: 'tesorera', roles: ['tesorera'], fraccionamientoId: TENANT_ID },
      session: { id: 's2' },
    } as never);

    const outcomes = await Promise.allSettled([
      caller1.aprobarComprobante({ comprobanteId: COMPROBANTE_ID }),
      caller2.aprobarComprobante({ comprobanteId: COMPROBANTE_ID }),
    ]);

    const fulfilled = outcomes.filter(o => o.status === 'fulfilled');
    const rejected = outcomes.filter(o => o.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT' });
    expect(state.pagosRegistrados).toBe(1);
  });

  it('ignora cualquier monto manipulado enviado por el cliente y recalcula desde la BD', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://sisco.test';

    const req = new Request('https://sisco.test/api/mercadopago/checkout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://sisco.test',
      },
      body: JSON.stringify({
        mesesAdelantados: 1,
        monto: 0.01,
        total: 1,
        unit_price: 1,
      }),
    });

    const res = await checkoutPost(req);
    expect(res.status).toBe(200);
    expect(state.mockPreferenceCreate).toHaveBeenCalledTimes(1);
    const callArg = state.mockPreferenceCreate.mock.calls[0]?.[0];
    // Para montoBase = 100.00 con comision MP, el total calculado en servidor es 120.91 (nunca 0.01 o 1)
    expect(callArg?.body.items[0].unit_price).toBe(120.91);
  });
});
