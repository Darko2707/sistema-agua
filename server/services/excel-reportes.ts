import type ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { MESES_CORTO as MESES_ES } from '@/lib/meses';

const COLOR_HEADER  = '1E4A6E';
const COLOR_PAGADO  = 'D1FAE5';
const COLOR_NO_PAGO = 'FEE2E2';
const COLOR_ROW_ALT = 'F0F9FF';
const COLOR_WHITE   = 'FFFFFF';

function headerFill(hex: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex } };
}

function border(): Partial<ExcelJS.Borders> {
  const thin = { style: 'thin' as const, color: { argb: 'FFD1D5DB' } };
  return { top: thin, left: thin, bottom: thin, right: thin };
}

function getLogoBuffer(): Buffer | null {
  try {
    return Buffer.from(fs.readFileSync(path.join(process.cwd(), 'public', 'logo2SIS4S.png')));
  } catch {
    return null;
  }
}

// Agrega el logo en la esquina superior derecha de la hoja.
// totalDataCols: número de columnas de datos (para posicionar el logo a la derecha).
function agregarLogo(wb: ExcelJS.Workbook, ws: ExcelJS.Worksheet, totalDataCols: number) {
  const logoBuffer = getLogoBuffer();
  if (!logoBuffer) return;
  // Fondo blanco detrás del logo para mejorar visibilidad sobre fondos coloreados
  const whiteFill: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
  for (let r = 1; r <= 4; r++) {
    const cell = ws.getCell(r, totalDataCols + 1);
    cell.fill = whiteFill;
  }
  type ExcelImageBuffer = Parameters<ExcelJS.Workbook['addImage']>[0]['buffer'];
  const imageId = wb.addImage({ buffer: logoBuffer as unknown as ExcelImageBuffer, extension: 'png' });
  ws.addImage(imageId, {
    tl: { col: totalDataCols, row: 0 },     // columna justo después de los datos
    ext: { width: 56, height: 56 },
    editAs: 'oneCell',
  } as ExcelJS.ImagePosition);
  // Dar ancho a la columna donde está el logo
  ws.getColumn(totalDataCols + 1).width = 9;
}

// ─────────────────────────────────────────────────────────────────
// SEGURIDAD Y FORMATEO DE CELDAS (PREVENCIÓN DE INYECCIÓN DE FÓRMULAS)
// ─────────────────────────────────────────────────────────────────

/**
 * Previene la inyección de fórmulas en Excel (CSV / Spreadsheet Formula Injection).
 * Si un valor textual comienza con =, +, -, @ o caracteres de control, antepone un apóstrofe (')
 * para forzar a Excel a tratarlo como texto literal y no como una fórmula ejecutable.
 */
export function escapeExcelFormula(val: unknown): unknown {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'string') return val;
  if (/^[\t\r=+\-@]/.test(val) || /^[=+\-@]/.test(val.trim())) {
    return `'${val}`;
  }
  return val;
}

export function formatMetodo(metodo: string | null | undefined): string {
  if (!metodo) return 'Efectivo';
  const m = metodo.toLowerCase().trim();
  if (m === 'efectivo') return 'Efectivo';
  if (m === 'transferencia') return 'Transferencia';
  if (m === 'mercado_pago' || m === 'mercadopago') return 'Mercado Pago';
  return metodo;
}

export function formatEstado(estado: string | null | undefined): string {
  if (!estado) return 'Pagado';
  const e = estado.toLowerCase().trim();
  if (e === 'pagado') return 'Pagado';
  if (e === 'pendiente') return 'Pendiente';
  if (e === 'vencido') return 'Vencido';
  if (e === 'cancelado') return 'Cancelado';
  return estado;
}

export interface PagoReporteItem {
  id: string;
  fecha: Date;
  fechaTexto?: string;
  folio: string | null;
  residenteNombre: string;
  edificio: string;
  departamento: string;
  fraccionamiento: string;
  servicio: string;
  concepto: string;
  monto: number;
  estado: string;
  metodo: string | null;
  referenciaExterna: string | null;
  mes: number;
  anio: number;
}

export interface EstadoServicioReporteItem {
  residenteNombre: string;
  edificio: string;
  departamento: string;
  fraccionamiento: string;
  servicio: string;
  estado: string;
  metodo: string | null;
  monto: number;
  mes: number;
  anio: number;
}

export interface TotalPorServicio {
  servicio: string;
  total: number;
  cantidad: number;
}

// ─────────────────────────────────────────────────────────────────
// REPORTE DE RESIDENTES
// ─────────────────────────────────────────────────────────────────
export interface ResidenteReporte {
  nombre: string;
  telefono: string;
  edificio: string;
  departamento: string;
  estadoAgua: string;
  tenencia: string | null;
  nombrePropietario: string | null;
  telefonoPropietario: string | null;
  pagosAnio: { mes: number; anio: number; monto: number | null; estado: 'pagado' | 'pendiente' }[];
  totalPagado: number;
  mesesSinPagar: number;
  ultimoPago: Date | null;
  corteFisicoActivo?: boolean;
  ordenCorteEstado?: string | null;
  ordenReconexionEstado?: string | null;
}

export async function generarReporteResidentesExcel(params: {
  fraccionamiento: string;
  generadoEn: Date;
  residentes: ResidenteReporte[];
}): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SISCO';
  wb.created = params.generadoEn;

  const ws = wb.addWorksheet('Residentes', { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1 } });

  const periodos = params.residentes[0]?.pagosAnio ?? [];
  const totalCols = 13 + periodos.length; // columnas financieras y operativas

  // ── Logo (esquina superior derecha) ──────────────────────────
  agregarLogo(wb, ws, totalCols);

  // ── Título ────────────────────────────────────────────────────
  ws.mergeCells(1, 1, 1, totalCols);
  const titleCell = ws.getCell('A1');
  titleCell.value = `Reporte de Residentes — ${params.fraccionamiento}`;
  titleCell.font  = { bold: true, size: 16, color: { argb: 'FF' + COLOR_HEADER } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  ws.mergeCells(2, 1, 2, totalCols);
  const subCell = ws.getCell('A2');
  subCell.value = `Generado: ${params.generadoEn.toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}`;
  subCell.font  = { size: 10, color: { argb: 'FF6B7280' } };
  subCell.alignment = { horizontal: 'center' };
  ws.getRow(2).height = 20;

  // ── Encabezados ───────────────────────────────────────────────
  const headerRow = ws.addRow([
    'Nombre', 'Teléfono', 'Edificio', 'Depto.', 'Estado', 'Tenencia', 'Propietario / Tel.',
    ...periodos.map(p => `${MESES_ES[p.mes - 1]} ${String(p.anio).slice(2)}`),
    'Total 12m', 'Sin pagar', 'Último pago',
  ]);
  const operacionHeaderCol = 11 + periodos.length;
  headerRow.getCell(operacionHeaderCol).value = 'Corte fisico';
  headerRow.getCell(operacionHeaderCol + 1).value = 'Orden corte';
  headerRow.getCell(operacionHeaderCol + 2).value = 'Orden reconex.';
  headerRow.height = 22;
  headerRow.eachCell(cell => {
    cell.fill      = headerFill(COLOR_HEADER);
    cell.font      = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border    = border();
  });

  // ── Datos ─────────────────────────────────────────────────────
  const estadoLabel: Record<string, string> = {
    activo:                'Activo',
    pendiente_corte:       'Pte. Corte',
    cortado:               'Cortado',
    pendiente_reconexion:  'Pte. Reconex.',
  };

  params.residentes.forEach((r, i) => {
    const propietarioInfo = r.tenencia === 'inquilino' && r.nombrePropietario
      ? `${r.nombrePropietario}${r.telefonoPropietario ? ' · ' + r.telefonoPropietario : ''}`
      : '';

    const rowData: (string | number | null)[] = [
      r.nombre,
      r.telefono,
      r.edificio,
      r.departamento,
      estadoLabel[r.estadoAgua] ?? r.estadoAgua,
      r.tenencia === 'inquilino' ? 'Inquilino' : 'Propietario',
      propietarioInfo || '—',
      ...r.pagosAnio.map(p => p.estado === 'pagado' ? 'SI' : 'NO'),
      r.totalPagado,
      r.mesesSinPagar,
      r.ultimoPago ? new Date(r.ultimoPago).toLocaleDateString('es-MX') : '—',
    ];
    rowData.push(
      r.corteFisicoActivo ? 'Activo' : 'No',
      r.ordenCorteEstado ?? 'â€”',
      r.ordenReconexionEstado ?? 'â€”',
    );
    const row = ws.addRow(rowData);
    row.height = 18;
    const isAlt = i % 2 === 1;

    row.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.border    = border();
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      const mesCols = periodos.length;
      if (colNum >= 8 && colNum <= 7 + mesCols) {
        const pagado = cell.value === 'SI';
        cell.fill = headerFill(pagado ? COLOR_PAGADO : COLOR_NO_PAGO);
        cell.font = { bold: true, color: { argb: pagado ? 'FF065F46' : 'FF991B1B' }, size: 9 };
      } else {
        cell.fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
        cell.font = { size: 9 };
        if (colNum === 1) cell.alignment.horizontal = 'left';
        if (colNum === 7 && r.tenencia === 'inquilino' && r.nombrePropietario) {
          cell.font = { size: 9, color: { argb: 'FFB45309' } };
          cell.alignment.horizontal = 'left';
        }
      }
    });

    const totalCol = 8 + periodos.length;
    const totalCell = row.getCell(totalCol);
    totalCell.numFmt = '"$"#,##0.00';
    totalCell.font   = { bold: true, color: { argb: 'FF065F46' }, size: 9 };

    const sinPagarCell = row.getCell(totalCol + 1);
    if (r.mesesSinPagar > 0) {
      sinPagarCell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 9 };
    }
  });

  // ── Resumen al final ──────────────────────────────────────────
  ws.addRow([]);
  const sumRow = ws.addRow([
    `Total residentes: ${params.residentes.length}`,
    '', '', '', '', '', '',
    ...periodos.map((_,idx) => {
      return params.residentes.filter(r => r.pagosAnio[idx]?.estado === 'pagado').length;
    }),
    params.residentes.reduce((s, r) => s + r.totalPagado, 0),
    params.residentes.reduce((s, r) => s + r.mesesSinPagar, 0),
    '',
  ]);
  sumRow.height = 20;
  sumRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
    if (colNum === 1 || colNum >= 8) {
      cell.fill   = headerFill('EFF6FF');
      cell.font   = { bold: true, size: 9, color: { argb: 'FF1E40AF' } };
      cell.border = border();
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    if (colNum === 8 + periodos.length) cell.numFmt = '"$"#,##0.00';
  });
  ws.getCell(sumRow.number, 1).alignment = { horizontal: 'left' };

  // ── Anchos de columna ─────────────────────────────────────────
  ws.getColumn(1).width  = 22;
  ws.getColumn(2).width  = 14;
  ws.getColumn(3).width  = 9;
  ws.getColumn(4).width  = 9;
  ws.getColumn(5).width  = 14;
  ws.getColumn(6).width  = 12;
  ws.getColumn(7).width  = 28;
  for (let c = 8; c <= 7 + periodos.length; c++) ws.getColumn(c).width = 8;
  ws.getColumn(8 + periodos.length).width     = 11;
  ws.getColumn(8 + periodos.length + 1).width = 10;
  ws.getColumn(8 + periodos.length + 2).width = 13;

  ws.views = [{ state: 'frozen', xSplit: 5, ySplit: 3 }];

  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer);
}

interface ServicioResumenRow {
  servicio: string;
  esperado: number;
  cobrado: number;
  pendiente: number;
}

function normalizarNombreServicio(nombre: string): string {
  const clean = nombre.trim();
  if (!clean) return 'Servicio';
  if (clean.toLowerCase() === 'agua' || clean.toLowerCase().includes('bomba')) {
    return 'Mantenimiento de bomba';
  }
  return clean;
}

function ordenarServicios(nombres: Iterable<string>): string[] {
  return Array.from(new Set(nombres)).sort((a, b) => {
    if (a === 'Mantenimiento de bomba') return -1;
    if (b === 'Mantenimiento de bomba') return 1;
    return a.localeCompare(b, 'es');
  });
}

function calcularResumenPorServicio(params: {
  estadoServicios?: EstadoServicioReporteItem[];
  totalesPorServicio?: TotalPorServicio[];
  pagos?: PagoReporteItem[];
  serviciosActivos?: string[];
}): ServicioResumenRow[] {
  const mapa = new Map<string, ServicioResumenRow>();
  const ensure = (rawName: string): ServicioResumenRow => {
    const servicio = normalizarNombreServicio(rawName);
    let row = mapa.get(servicio);
    if (!row) {
      row = { servicio, esperado: 0, cobrado: 0, pendiente: 0 };
      mapa.set(servicio, row);
    }
    return row;
  };

  for (const s of params.serviciosActivos ?? []) {
    ensure(s);
  }

  const estados = params.estadoServicios ?? [];
  if (estados.length > 0) {
    for (const item of estados) {
      const row = ensure(item.servicio);
      const monto = Number(item.monto) || 0;
      row.esperado += monto;
      if (item.estado === 'pagado') {
        row.cobrado += monto;
      } else if (item.estado === 'pendiente') {
        row.pendiente += monto;
      }
    }
  } else {
    // Respaldo cuando un test unitario invoca el generador solo con totalesPorServicio/pagos
    for (const t of params.totalesPorServicio ?? []) {
      const row = ensure(t.servicio);
      row.cobrado += Number(t.total) || 0;
      row.esperado += Number(t.total) || 0;
    }
    if ((params.totalesPorServicio ?? []).length === 0) {
      for (const p of params.pagos ?? []) {
        if (p.estado === 'pagado') {
          const row = ensure(p.servicio);
          row.cobrado += Number(p.monto) || 0;
          row.esperado += Number(p.monto) || 0;
        }
      }
    }
  }

  return ordenarServicios(mapa.keys()).map((k) => mapa.get(k)!);
}

function calcularPendientePorEdificio(estadoServicios?: EstadoServicioReporteItem[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of estadoServicios ?? []) {
    if (item.estado === 'pendiente') {
      const ed = item.edificio ?? '';
      map.set(ed, (map.get(ed) ?? 0) + (Number(item.monto) || 0));
    }
  }
  return map;
}

function agregarHojaResumen(
  wb: ExcelJS.Workbook,
  params: {
    fraccionamiento: string;
    periodoLabel: string;
    generadoEn: Date;
    totalEsperado: number;
    totalCobrado: number;
    totalPendiente: number;
    saldoCaja: number;
    porcentajeCobranza: number;
    totalGastos: number;
    totalIngresosAdicionales: number;
    porEdificio: EdificioFinanciero[];
    serviciosResumen: ServicioResumenRow[];
    pendientePorEdificio: Map<string, number>;
  },
) {
  const wsR = wb.addWorksheet('Resumen');
  agregarLogo(wb, wsR, 6);

  wsR.mergeCells('A1:F1');
  const t = wsR.getCell('A1');
  t.value = `Reporte Financiero — ${params.fraccionamiento}`;
  t.font = { bold: true, size: 16, color: { argb: 'FF' + COLOR_HEADER } };
  t.alignment = { horizontal: 'center', vertical: 'middle' };
  wsR.getRow(1).height = 36;

  wsR.mergeCells('A2:F2');
  const sub = wsR.getCell('A2');
  sub.value = `Período: ${params.periodoLabel}   |   Generado: ${params.generadoEn.toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}`;
  sub.font = { size: 10, color: { argb: 'FF6B7280' } };
  sub.alignment = { horizontal: 'center' };
  wsR.getRow(2).height = 20;

  wsR.addRow([]);

  // 1. Indicadores principales (4 KPIs + % Cobranza + Gastos/Ingresos solo si > 0)
  const kpis: Array<[string, number, string]> = [
    ['Esperado',      params.totalEsperado,      '"$"#,##0.00'],
    ['Cobrado',       params.totalCobrado,       '"$"#,##0.00'],
    ['Pendiente',     params.totalPendiente,     '"$"#,##0.00'],
    ['Saldo de caja', params.saldoCaja,          '"$"#,##0.00'],
    ['% Cobranza',    params.porcentajeCobranza, '0.0"%"'],
  ];
  if (params.totalGastos > 0) {
    kpis.push(['Gastos', params.totalGastos, '"$"#,##0.00']);
  }
  if (params.totalIngresosAdicionales > 0) {
    kpis.push(['Ingresos adicionales', params.totalIngresosAdicionales, '"$"#,##0.00']);
  }

  const kpiHeader = wsR.addRow(['Indicador', 'Valor']);
  kpiHeader.height = 20;
  kpiHeader.eachCell((cell) => {
    cell.fill = headerFill(COLOR_HEADER);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = border();
  });

  kpis.forEach(([label, value, fmt], i) => {
    const row = wsR.addRow([label, value]);
    row.height = 19;
    const isAlt = i % 2 === 1;
    row.getCell(1).fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
    row.getCell(1).font = { bold: true, size: 10 };
    row.getCell(1).border = border();
    row.getCell(1).alignment = { vertical: 'middle' };
    row.getCell(2).fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
    row.getCell(2).numFmt = fmt;
    row.getCell(2).border = border();
    row.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' };
    if (label === 'Cobrado' || label === 'Saldo de caja') {
      row.getCell(2).font = { bold: true, color: { argb: params.saldoCaja >= 0 ? 'FF065F46' : 'FF991B1B' }, size: 10 };
    } else if (label === 'Pendiente' && value > 0) {
      row.getCell(2).font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
    } else if (label === 'Gastos') {
      row.getCell(2).font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
    } else {
      row.getCell(2).font = { bold: true, size: 10 };
    }
  });

  wsR.addRow([]);

  // 2. Desglose por servicio (Esperado, Cobrado, Pendiente)
  const srvTitle = wsR.addRow(['Desglose por servicio']);
  srvTitle.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF' + COLOR_HEADER } };
  const srvHeader = wsR.addRow(['Servicio', 'Esperado', 'Cobrado', 'Pendiente']);
  srvHeader.height = 20;
  srvHeader.eachCell((cell) => {
    cell.fill = headerFill(COLOR_HEADER);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = border();
  });

  params.serviciosResumen.forEach((s, i) => {
    const row = wsR.addRow([escapeExcelFormula(s.servicio), s.esperado, s.cobrado, s.pendiente]);
    row.height = 18;
    const isAlt = i % 2 === 1;
    row.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
      cell.border = border();
      cell.font = { size: 10 };
      if (colNum === 1) {
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      } else {
        cell.numFmt = '"$"#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
      if (colNum === 3) cell.font = { bold: true, color: { argb: 'FF065F46' }, size: 10 };
      if (colNum === 4 && s.pendiente > 0) cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
    });
  });

  const totSrvEsp = params.serviciosResumen.reduce((s, r) => s + r.esperado, 0);
  const totSrvCob = params.serviciosResumen.reduce((s, r) => s + r.cobrado, 0);
  const totSrvPen = params.serviciosResumen.reduce((s, r) => s + r.pendiente, 0);
  const srvTotal = wsR.addRow(['Total', totSrvEsp, totSrvCob, totSrvPen]);
  srvTotal.height = 20;
  srvTotal.eachCell({ includeEmpty: true }, (cell, colNum) => {
    cell.fill = headerFill('DBEAFE');
    cell.font = { bold: true, size: 10, color: { argb: 'FF1E40AF' } };
    cell.border = border();
    cell.alignment = { horizontal: colNum === 1 ? 'left' : 'right', vertical: 'middle' };
    if (colNum > 1) cell.numFmt = '"$"#,##0.00';
  });

  wsR.addRow([]);

  // 3. Cobranza por edificio (Cuentas, Pagaron, Morosos, Cobrado, Pendiente)
  const edTitle = wsR.addRow(['Cobranza por edificio']);
  edTitle.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF' + COLOR_HEADER } };
  const edHeader = wsR.addRow(['Edificio', 'Cuentas', 'Pagaron', 'Morosos', 'Cobrado', 'Pendiente']);
  edHeader.height = 20;
  edHeader.eachCell((cell) => {
    cell.fill = headerFill(COLOR_HEADER);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = border();
  });

  let sumCuentas = 0;
  let sumPagaron = 0;
  let sumMorosos = 0;
  let sumCobradoEd = 0;
  let sumPendienteEd = 0;

  params.porEdificio.forEach((ed, i) => {
    const cuentas = ed.residentesActivos + ed.residentesMorosos;
    const pendienteEd = params.pendientePorEdificio.get(ed.edificio) ?? 0;
    sumCuentas += cuentas;
    sumPagaron += ed.residentesActivos;
    sumMorosos += ed.residentesMorosos;
    sumCobradoEd += ed.totalPagado;
    sumPendienteEd += pendienteEd;

    const row = wsR.addRow([
      `Edif. ${ed.edificio}`,
      cuentas,
      ed.residentesActivos,
      ed.residentesMorosos,
      ed.totalPagado,
      pendienteEd,
    ]);
    row.height = 18;
    const isAlt = i % 2 === 1;
    row.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
      cell.border = border();
      cell.font = { size: 10 };
      if (colNum === 1) {
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      } else if (colNum >= 5) {
        cell.numFmt = '"$"#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
      if (colNum === 4 && ed.residentesMorosos > 0) cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
      if (colNum === 5) cell.font = { bold: true, color: { argb: 'FF065F46' }, size: 10 };
      if (colNum === 6 && pendienteEd > 0) cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
    });
  });

  const edTotal = wsR.addRow(['Total', sumCuentas, sumPagaron, sumMorosos, sumCobradoEd, sumPendienteEd]);
  edTotal.height = 20;
  edTotal.eachCell({ includeEmpty: true }, (cell, colNum) => {
    cell.fill = headerFill('DBEAFE');
    cell.font = { bold: true, size: 10, color: { argb: 'FF1E40AF' } };
    cell.border = border();
    cell.alignment = { horizontal: colNum === 1 ? 'left' : colNum >= 5 ? 'right' : 'center', vertical: 'middle' };
    if (colNum >= 5) cell.numFmt = '"$"#,##0.00';
  });

  [28, 16, 16, 16, 16, 16].forEach((w, idx) => { wsR.getColumn(idx + 1).width = w; });
}

function agregarHojaCobranza(
  wb: ExcelJS.Workbook,
  params: {
    fraccionamiento: string;
    periodoLabel: string;
    generadoEn: Date;
    estadoServicios?: EstadoServicioReporteItem[];
    serviciosActivos?: string[];
  },
) {
  const ws = wb.addWorksheet('Cobranza');
  const items = params.estadoServicios ?? [];
  const serviciosSet = new Set<string>(
    (params.serviciosActivos ?? []).map(normalizarNombreServicio),
  );
  for (const it of items) {
    serviciosSet.add(normalizarNombreServicio(it.servicio));
  }
  const serviciosCols = ordenarServicios(serviciosSet);
  const totalCols = 2 + serviciosCols.length + 2; // Cuenta, Residente, ...servicios, Total, Adeudo
  agregarLogo(wb, ws, totalCols);

  ws.mergeCells(1, 1, 1, totalCols);
  const t = ws.getCell('A1');
  t.value = `Cobranza por Cuenta — ${params.fraccionamiento}`;
  t.font = { bold: true, size: 14, color: { argb: 'FF' + COLOR_HEADER } };
  t.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 34;

  ws.mergeCells(2, 1, 2, totalCols);
  const sub = ws.getCell('A2');
  sub.value = `Período: ${params.periodoLabel}   |   Generado: ${params.generadoEn.toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}`;
  sub.font = { size: 10, color: { argb: 'FF6B7280' } };
  sub.alignment = { horizontal: 'center' };
  ws.getRow(2).height = 20;

  ws.addRow([]);

  const headers = ['Cuenta', 'Residente', ...serviciosCols, 'Total', 'Adeudo'];
  const hRow = ws.addRow(headers);
  hRow.height = 22;
  hRow.eachCell((cell) => {
    cell.fill = headerFill(COLOR_HEADER);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = border();
  });

  if (items.length === 0) {
    const emptyRow = ws.addRow(['Sin cuentas registradas en el período']);
    ws.mergeCells(emptyRow.number, 1, emptyRow.number, totalCols);
    emptyRow.getCell(1).alignment = { horizontal: 'center' };
    emptyRow.getCell(1).font = { italic: true, color: { argb: 'FF6B7280' } };
  } else {
    type CuentaAcc = {
      cuenta: string;
      residente: string;
      servicios: Map<string, { pagado: number; pendiente: number }>;
      totalCobrado: number;
      adeudo: number;
    };
    const cuentas = new Map<string, CuentaAcc>();

    for (const it of items) {
      const ed = it.edificio ?? '';
      const dep = it.departamento ?? '';
      const cuenta = ed && dep ? `${ed}-${dep}` : ed || dep || 'Sin vivienda';
      const key = `${cuenta}::${it.residenteNombre}`;
      let acc = cuentas.get(key);
      if (!acc) {
        acc = {
          cuenta,
          residente: it.residenteNombre,
          servicios: new Map(),
          totalCobrado: 0,
          adeudo: 0,
        };
        cuentas.set(key, acc);
      }
      const srvName = normalizarNombreServicio(it.servicio);
      const cell = acc.servicios.get(srvName) ?? { pagado: 0, pendiente: 0 };
      const monto = Number(it.monto) || 0;
      if (it.estado === 'pagado') {
        cell.pagado += monto;
        acc.totalCobrado += monto;
      } else if (it.estado === 'pendiente') {
        cell.pendiente += monto;
        acc.adeudo += monto;
      }
      acc.servicios.set(srvName, cell);
    }

    const sortedCuentas = Array.from(cuentas.values()).sort((a, b) =>
      a.cuenta.localeCompare(b.cuenta, 'es', { numeric: true }),
    );

    let granTotalCobrado = 0;
    let granTotalAdeudo = 0;

    sortedCuentas.forEach((acc, i) => {
      granTotalCobrado += acc.totalCobrado;
      granTotalAdeudo += acc.adeudo;

      const srvCells = serviciosCols.map((srv) => {
        const st = acc.servicios.get(srv);
        if (!st) return '—';
        if (st.pendiente > 0) return st.pendiente;
        if (st.pagado > 0) return '✓';
        return '—';
      });

      const row = ws.addRow([
        escapeExcelFormula(acc.cuenta),
        escapeExcelFormula(acc.residente),
        ...srvCells,
        acc.totalCobrado,
        acc.adeudo,
      ]);
      row.height = 19;
      const isAlt = i % 2 === 1;
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        cell.fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
        cell.border = border();
        cell.font = { size: 10 };
        if (colNum <= 2) {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        } else if (colNum >= totalCols - 1) {
          cell.numFmt = '"$"#,##0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          if (colNum === totalCols - 1) cell.font = { bold: true, color: { argb: 'FF065F46' }, size: 10 };
          if (colNum === totalCols && acc.adeudo > 0) cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
        } else if (cell.value === '✓') {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.font = { bold: true, color: { argb: 'FF065F46' }, size: 11 };
          cell.fill = headerFill(COLOR_PAGADO);
        } else if (typeof cell.value === 'number') {
          cell.numFmt = '"$"#,##0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
          cell.fill = headerFill(COLOR_NO_PAGO);
        } else {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.font = { color: { argb: 'FF9CA3AF' }, size: 10 };
        }
      });
    });

    const totalRow = ws.addRow([
      'TOTAL',
      `${sortedCuentas.length} cuentas`,
      ...serviciosCols.map(() => ''),
      granTotalCobrado,
      granTotalAdeudo,
    ]);
    totalRow.height = 21;
    totalRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.fill = headerFill('DBEAFE');
      cell.font = { bold: true, size: 10, color: { argb: 'FF1E40AF' } };
      cell.border = border();
      cell.alignment = { horizontal: colNum <= 2 ? 'left' : 'right', vertical: 'middle' };
      if (colNum >= totalCols - 1) cell.numFmt = '"$"#,##0.00';
    });
  }

  ws.getColumn(1).width = 14;
  ws.getColumn(2).width = 24;
  for (let c = 3; c <= 2 + serviciosCols.length; c++) {
    ws.getColumn(c).width = Math.max(14, serviciosCols[c - 3].length + 4);
  }
  ws.getColumn(totalCols - 1).width = 14;
  ws.getColumn(totalCols).width = 14;
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 4 }];
}

function agregarHojaMovimientos(
  wb: ExcelJS.Workbook,
  params: {
    fraccionamiento: string;
    periodoLabel: string;
    generadoEn: Date;
    pagos?: PagoReporteItem[];
    gastos?: GastoReporte[];
    ingresos?: IngresoAdicionalReporte[];
  },
) {
  const ws = wb.addWorksheet('Movimientos');
  const totalCols = 7;
  agregarLogo(wb, ws, totalCols);

  ws.mergeCells('A1:G1');
  const t = ws.getCell('A1');
  t.value = `Movimientos — ${params.fraccionamiento}`;
  t.font = { bold: true, size: 14, color: { argb: 'FF' + COLOR_HEADER } };
  t.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 34;

  ws.mergeCells('A2:G2');
  const sub = ws.getCell('A2');
  sub.value = `Período: ${params.periodoLabel}   |   Generado: ${params.generadoEn.toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}`;
  sub.font = { size: 10, color: { argb: 'FF6B7280' } };
  sub.alignment = { horizontal: 'center' };
  ws.getRow(2).height = 20;

  ws.addRow([]);

  const hRow = ws.addRow(['Fecha', 'Tipo', 'Cuenta', 'Concepto', 'Método', 'Folio', 'Importe']);
  hRow.height = 22;
  hRow.eachCell((cell) => {
    cell.fill = headerFill(COLOR_HEADER);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = border();
  });

  type MovimientoRow = {
    fecha: Date;
    fechaTexto?: string;
    tipo: 'Pago' | 'Gasto' | 'Ingreso';
    cuenta: string;
    concepto: string;
    metodo: string;
    folio: string;
    importe: number;
  };

  // Agrupar pagos que comparten referencia externa o transacción exacta (residente + método + timestamp)
  const gruposPago = new Map<string, {
    fecha: Date;
    fechaTexto?: string;
    cuenta: string;
    servicios: Set<string>;
    periodos: Set<string>;
    metodo: string;
    folios: Set<string>;
    importe: number;
  }>();

  for (const p of params.pagos ?? []) {
    if (p.estado !== 'pagado') continue;
    const fecha = p.fecha instanceof Date ? p.fecha : new Date(p.fecha);
    const cuentaBase = p.edificio && p.departamento
      ? `${p.edificio}-${p.departamento}`
      : p.edificio || p.departamento || p.residenteNombre;
    const metodo = formatMetodo(p.metodo);
    const key = p.referenciaExterna
      ? `ref:${cuentaBase}:${p.referenciaExterna}`
      : `tx:${cuentaBase}:${metodo}:${fecha.getTime()}`;

    let grp = gruposPago.get(key);
    if (!grp) {
      grp = {
        fecha,
        fechaTexto: p.fechaTexto,
        cuenta: `${cuentaBase} · ${p.residenteNombre}`,
        servicios: new Set(),
        periodos: new Set(),
        metodo,
        folios: new Set(),
        importe: 0,
      };
      gruposPago.set(key, grp);
    }
    grp.servicios.add(normalizarNombreServicio(p.servicio));
    grp.periodos.add(`${MESES_ES[p.mes - 1]} ${p.anio}`);
    if (p.folio) grp.folios.add(p.folio);
    grp.importe += Number(p.monto) || 0;
  }

  const movimientos: MovimientoRow[] = [];

  for (const grp of gruposPago.values()) {
    const srvList = Array.from(grp.servicios).join(', ');
    const perList = Array.from(grp.periodos).join(', ');
    const folioList = Array.from(grp.folios);
    const folioTexto = folioList.length <= 2
      ? folioList.join(', ')
      : `${folioList[0]} (+${folioList.length - 1})`;
    movimientos.push({
      fecha: grp.fecha,
      fechaTexto: grp.fechaTexto,
      tipo: 'Pago',
      cuenta: grp.cuenta,
      concepto: `${srvList} (${perList})`,
      metodo: grp.metodo,
      folio: folioTexto || '—',
      importe: grp.importe,
    });
  }

  for (const g of params.gastos ?? []) {
    const fecha = g.fecha instanceof Date ? g.fecha : new Date(g.fecha);
    movimientos.push({
      fecha,
      tipo: 'Gasto',
      cuenta: g.categoria || 'General',
      concepto: g.concepto,
      metodo: 'Egreso',
      folio: '—',
      importe: -(Number(g.monto) || 0),
    });
  }

  for (const ing of params.ingresos ?? []) {
    const fecha = ing.fecha instanceof Date ? ing.fecha : new Date(ing.fecha);
    movimientos.push({
      fecha,
      tipo: 'Ingreso',
      cuenta: 'Ingreso adicional',
      concepto: ing.concepto,
      metodo: 'Ingreso',
      folio: '—',
      importe: Number(ing.monto) || 0,
    });
  }

  movimientos.sort((a, b) => a.fecha.getTime() - b.fecha.getTime());

  if (movimientos.length === 0) {
    const emptyRow = ws.addRow(['Sin movimientos registrados en el período']);
    ws.mergeCells(emptyRow.number, 1, emptyRow.number, totalCols);
    emptyRow.getCell(1).alignment = { horizontal: 'center' };
    emptyRow.getCell(1).font = { italic: true, color: { argb: 'FF6B7280' } };
  } else {
    let totalImporte = 0;
    movimientos.forEach((m, i) => {
      totalImporte += m.importe;
      const fechaStr = m.fechaTexto ?? m.fecha.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const row = ws.addRow([
        fechaStr,
        m.tipo,
        escapeExcelFormula(m.cuenta),
        escapeExcelFormula(m.concepto),
        escapeExcelFormula(m.metodo),
        escapeExcelFormula(m.folio),
        m.importe,
      ]);
      row.height = 19;
      const isAlt = i % 2 === 1;
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        cell.fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
        cell.border = border();
        cell.font = { size: 10 };
        if (colNum === 1 || colNum === 2 || colNum === 5) {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else if (colNum === 7) {
          cell.numFmt = '"$"#,##0.00;-"$"#,##0.00;"$"0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          cell.font = {
            bold: true,
            color: { argb: m.tipo === 'Gasto' ? 'FF991B1B' : 'FF065F46' },
            size: 10,
          };
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        }
      });
    });

    const totRow = ws.addRow(['TOTAL', `${movimientos.length} mov.`, '', '', '', '', totalImporte]);
    totRow.height = 21;
    totRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.fill = headerFill('DBEAFE');
      cell.font = { bold: true, size: 10, color: { argb: 'FF1E40AF' } };
      cell.border = border();
      cell.alignment = { horizontal: colNum === 7 ? 'right' : colNum === 1 ? 'left' : 'center', vertical: 'middle' };
      if (colNum === 7) cell.numFmt = '"$"#,##0.00;-"$"#,##0.00;"$"0.00';
    });
  }

  [13, 10, 26, 38, 15, 22, 15].forEach((w, idx) => { ws.getColumn(idx + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 4 }];
}

// ─────────────────────────────────────────────────────────────────
// REPORTE FINANCIERO
// ─────────────────────────────────────────────────────────────────
export interface GastoReporte {
  concepto: string;
  monto: string | number;
  categoria: string;
  fecha: Date;
}

export interface IngresoAdicionalReporte {
  concepto: string;
  monto: string | number;
  fecha: Date;
}

export interface EdificioFinanciero {
  edificio: string;
  totalPagado: number;
  cantidadPagos: number;
  residentesActivos: number;
  residentesMorosos: number;
}

export async function generarReporteFinancieroExcel(params: {
  fraccionamiento: string;
  mes: number;
  anio: number;
  generadoEn: Date;
  totalRecaudado: number;
  totalPagos?: number;
  totalEsperadoCargos?: number;
  saldoPendiente?: number;
  totalIngresosAdicionales?: number;
  totalResidentes: number;
  totalPagaron: number;
  totalMorosos: number;
  porcentajeCobranza: number;
  saldo: number;
  totalGastos: number;
  porEdificio: EdificioFinanciero[];
  gastos: GastoReporte[];
  ingresos?: IngresoAdicionalReporte[];
  pagos?: PagoReporteItem[];
  estadoServicios?: EstadoServicioReporteItem[];
  totalesPorServicio?: TotalPorServicio[];
  serviciosActivos?: string[];
}): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SISCO';
  wb.created = params.generadoEn;

  const mesNombre = MESES_ES[params.mes - 1];
  const periodoLabel = `${mesNombre} ${params.anio}`;
  const serviciosResumen = calcularResumenPorServicio({
    estadoServicios: params.estadoServicios,
    totalesPorServicio: params.totalesPorServicio,
    pagos: params.pagos,
    serviciosActivos: params.serviciosActivos,
  });
  const pendientePorEdificio = calcularPendientePorEdificio(params.estadoServicios);
  const totalIngresosAdicionales = params.totalIngresosAdicionales
    ?? (params.ingresos ?? []).reduce((s, ing) => s + Number(ing.monto), 0);

  // Hoja 1: Resumen
  agregarHojaResumen(wb, {
    fraccionamiento: params.fraccionamiento,
    periodoLabel,
    generadoEn: params.generadoEn,
    totalEsperado: params.totalEsperadoCargos ?? 0,
    totalCobrado: params.totalRecaudado,
    totalPendiente: params.saldoPendiente ?? 0,
    saldoCaja: params.saldo,
    porcentajeCobranza: params.porcentajeCobranza,
    totalGastos: params.totalGastos,
    totalIngresosAdicionales,
    porEdificio: params.porEdificio,
    serviciosResumen,
    pendientePorEdificio,
  });

  // Hoja 2: Cobranza
  agregarHojaCobranza(wb, {
    fraccionamiento: params.fraccionamiento,
    periodoLabel,
    generadoEn: params.generadoEn,
    estadoServicios: params.estadoServicios,
    serviciosActivos: params.serviciosActivos,
  });

  // Hoja 3: Movimientos
  agregarHojaMovimientos(wb, {
    fraccionamiento: params.fraccionamiento,
    periodoLabel,
    generadoEn: params.generadoEn,
    pagos: params.pagos,
    gastos: params.gastos,
    ingresos: params.ingresos,
  });

  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer);
}

// ─────────────────────────────────────────────────────────────────
// REPORTE FINANCIERO — RANGO DE MESES
// ─────────────────────────────────────────────────────────────────

export interface MesResumen {
  mes:   number;
  anio:  number;
  totalPagos:               number;
  totalIngresosAdicionales: number;
  totalRecaudado:           number;
  totalGastos:              number;
  saldo:                    number;
  cantidadPagos:            number;
  totalEsperadoCargos?:     number;
  saldoPendiente?:          number;
}

export interface GastoRangoReporte extends GastoReporte {
  mes:  number;
  anio: number;
}

export interface IngresoRangoReporte extends IngresoAdicionalReporte {
  mes:  number;
  anio: number;
}

export async function generarReporteFinancieroRangoExcel(params: {
  fraccionamiento: string;
  mesDesde:    number;
  anioDesde:   number;
  mesHasta:    number;
  anioHasta:   number;
  generadoEn:  Date;
  totalRecaudado:            number;
  totalPagos:                number;
  totalEsperadoCargos?:      number;
  saldoPendiente?:           number;
  totalIngresosAdicionales:  number;
  totalGastos:               number;
  saldo:                     number;
  totalResidentes:           number;
  porEdificio:  EdificioFinanciero[];
  gastos:       GastoRangoReporte[];
  ingresos:     IngresoRangoReporte[];
  porMes:       MesResumen[];
  pagos?:       PagoReporteItem[];
  estadoServicios?: EstadoServicioReporteItem[];
  totalesPorServicio?: TotalPorServicio[];
  serviciosActivos?: string[];
}): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SISCO';
  wb.created = params.generadoEn;

  const periodoLabel = params.mesDesde === params.mesHasta && params.anioDesde === params.anioHasta
    ? `${MESES_ES[params.mesDesde - 1]} ${params.anioDesde}`
    : `${MESES_ES[params.mesDesde - 1]} ${params.anioDesde} — ${MESES_ES[params.mesHasta - 1]} ${params.anioHasta}`;

  const totalEsperado = params.totalEsperadoCargos
    ?? params.porMes.reduce((sum, m) => sum + (m.totalEsperadoCargos ?? 0), 0);
  const totalPendiente = params.saldoPendiente
    ?? params.porMes.reduce((sum, m) => sum + (m.saldoPendiente ?? 0), 0);
  const porcentajeCobranza = totalEsperado > 0
    ? Math.round((params.totalRecaudado / totalEsperado) * 1000) / 10
    : 0;

  const serviciosResumen = calcularResumenPorServicio({
    estadoServicios: params.estadoServicios,
    totalesPorServicio: params.totalesPorServicio,
    pagos: params.pagos,
    serviciosActivos: params.serviciosActivos,
  });
  const pendientePorEdificio = calcularPendientePorEdificio(params.estadoServicios);

  // Hoja 1: Resumen
  agregarHojaResumen(wb, {
    fraccionamiento: params.fraccionamiento,
    periodoLabel,
    generadoEn: params.generadoEn,
    totalEsperado,
    totalCobrado: params.totalRecaudado,
    totalPendiente,
    saldoCaja: params.saldo,
    porcentajeCobranza,
    totalGastos: params.totalGastos,
    totalIngresosAdicionales: params.totalIngresosAdicionales,
    porEdificio: params.porEdificio,
    serviciosResumen,
    pendientePorEdificio,
  });

  // Hoja 2: Cobranza
  agregarHojaCobranza(wb, {
    fraccionamiento: params.fraccionamiento,
    periodoLabel,
    generadoEn: params.generadoEn,
    estadoServicios: params.estadoServicios,
    serviciosActivos: params.serviciosActivos,
  });

  // Hoja 3: Movimientos
  agregarHojaMovimientos(wb, {
    fraccionamiento: params.fraccionamiento,
    periodoLabel,
    generadoEn: params.generadoEn,
    pagos: params.pagos,
    gastos: params.gastos,
    ingresos: params.ingresos,
  });

  // Hoja 4 (solo si hay más de 1 mes): Tendencia Por Mes
  if (params.porMes.length > 1) {
    const wsM = wb.addWorksheet('Por Mes');
    agregarLogo(wb, wsM, 7);

    wsM.mergeCells('A1:G1');
    const tm = wsM.getCell('A1');
    tm.value = `Tendencia Mensual — ${periodoLabel}`;
    tm.font = { bold: true, size: 14, color: { argb: 'FF' + COLOR_HEADER } };
    tm.alignment = { horizontal: 'center', vertical: 'middle' };
    wsM.getRow(1).height = 32;
    wsM.addRow([]);

    const mhRow = wsM.addRow(['Período', 'Esperado', 'Cobrado', 'Pendiente', 'Gastos', 'Saldo de caja', 'Cuentas pagadas']);
    mhRow.height = 20;
    mhRow.eachCell((cell) => {
      cell.fill = headerFill(COLOR_HEADER);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = border();
    });

    params.porMes.forEach((m, i) => {
      const row = wsM.addRow([
        `${MESES_ES[m.mes - 1]} ${m.anio}`,
        m.totalEsperadoCargos ?? 0,
        m.totalRecaudado,
        m.saldoPendiente ?? 0,
        m.totalGastos,
        m.saldo,
        m.cantidadPagos,
      ]);
      row.height = 18;
      const isAlt = i % 2 === 1;
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        cell.fill = headerFill(isAlt ? COLOR_ROW_ALT : COLOR_WHITE);
        cell.border = border();
        cell.alignment = { horizontal: colNum === 1 ? 'left' : colNum === 7 ? 'center' : 'right', vertical: 'middle' };
        cell.font = { size: 10 };
        if (colNum >= 2 && colNum <= 6) cell.numFmt = '"$"#,##0.00';
        if (colNum === 3) cell.font = { bold: true, color: { argb: 'FF065F46' }, size: 10 };
        if (colNum === 4 && (m.saldoPendiente ?? 0) > 0) cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
        if (colNum === 5 && m.totalGastos > 0) cell.font = { color: { argb: 'FF991B1B' }, size: 10 };
        if (colNum === 6) cell.font = { bold: true, color: { argb: m.saldo >= 0 ? 'FF065F46' : 'FF991B1B' }, size: 10 };
      });
    });

    const mTotalRow = wsM.addRow([
      'TOTAL',
      totalEsperado,
      params.totalRecaudado,
      totalPendiente,
      params.totalGastos,
      params.saldo,
      params.porMes.reduce((s, m) => s + m.cantidadPagos, 0),
    ]);
    mTotalRow.height = 20;
    mTotalRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.fill = headerFill('DBEAFE');
      cell.font = { bold: true, size: 10, color: { argb: 'FF1E40AF' } };
      cell.border = border();
      cell.alignment = { horizontal: colNum === 1 ? 'left' : colNum === 7 ? 'center' : 'right', vertical: 'middle' };
      if (colNum >= 2 && colNum <= 6) cell.numFmt = '"$"#,##0.00';
    });

    [16, 15, 15, 15, 14, 15, 15].forEach((width, index) => { wsM.getColumn(index + 1).width = width; });
  }

  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer);
}
