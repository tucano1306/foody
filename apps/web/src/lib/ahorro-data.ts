/**
 * ahorro-data.ts — lo que el ahorro lee y guarda en la base.
 *
 * Las cuentas están en `ahorro.ts` (puro); aquí solo las consultas, las dos
 * tablas propias y la foto del ingreso fijo de los meses que cierran.
 *
 * Las fechas se leen con la misma regla que `app-time.ts`: una medianoche UTC
 * exacta es «solo fecha» (un ticket metido con el calendario) y se lee en UTC;
 * cualquier otra hora es un instante y se lee en Miami. Sin ella, una compra
 * del 30 a las 22:00 caía en el mes siguiente.
 */
import { sql } from '@/lib/db';
import { APP_TZ, diaDeHoy } from '@/lib/app-time';
import { ensureDebtSchema } from '@/lib/debt-data';
import { normalizeExpenseKind } from '@/lib/expense-kind';
import {
  ensureExpenseKindSchema,
  ensureExpenseScopeSchema,
  ensureTripCreditSchema,
  ensureTripSplitsSchema,
} from '@/lib/ensure-schema';
import type { IncomeSource } from '@/lib/finance-engine';
import {
  SALDOS_QUE_SE_CUADRAN,
  TIPOS_DE_SALIDA,
  fijosPorCongelar,
  resumirAhorro,
  type DatosDeAhorro,
  type IngresoFijoCongelado,
  type ResumenDeAhorro,
  type SaldoReal,
  type SalidaDelDia,
  type TicketDelMes,
  type TipoDeSalida,
} from '@/lib/ahorro';

export type { TicketDelMes };

/** Los dos ámbitos ya calculados: la pantalla elige con el interruptor del negocio. */
export interface AhorroDelPlan {
  personal: ResumenDeAhorro;
  completo: ResumenDeAhorro;
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};

export const MES_VALIDO = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DIA_VALIDO = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Hoy, YYYY-MM-DD, en el calendario de Miami: el mismo de los tickets. */
export function hoyEnMiami(ahora: Date = new Date()): string {
  const d = diaDeHoy(ahora);
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

let ahorroListo = false;

/**
 * Las dos tablas del ahorro, y todo lo que sus consultas leen de otras.
 *
 * `ahorro_saldos`: lo que el usuario dice que tiene, uno por día como mucho.
 * Apuntar otra vez el mismo día CORRIGE el de ese día: si no, un dedazo
 * corregido al momento salía en el cuadre como dinero que se escapó.
 *
 * `ahorro_ingresos_fijos`: la foto del ingreso fijo de cada mes que cerró (ver
 * `IngresoFijoCongelado`). Borrar una fuente se lleva su historia y apagarla
 * no: la lectura se queda solo con las fotos de fuentes que existen. Sin clave
 * foránea a propósito: obligaría a crear antes la tabla de ingresos, y estas
 * rutas no tienen por qué haber pasado por el Plan.
 */
export async function ensureAhorroSchema(): Promise<void> {
  if (ahorroListo) return;
  await ensureExpenseScopeSchema();
  await ensureExpenseKindSchema();
  await ensureTripSplitsSchema();
  await ensureTripCreditSchema();
  await ensureDebtSchema();
  await sql`
    CREATE TABLE IF NOT EXISTS ahorro_saldos (
      id         UUID          PRIMARY KEY,
      user_id    UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      dia        DATE          NOT NULL,
      monto      DECIMAL(12,2) NOT NULL,
      created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
      CONSTRAINT uq_ahorro_saldos_user_dia UNIQUE (user_id, dia)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS ahorro_ingresos_fijos (
      user_id    UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      income_id  UUID          NOT NULL,
      mes        CHAR(7)       NOT NULL,
      monto      DECIMAL(12,2) NOT NULL,
      negocio    DECIMAL(12,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, income_id, mes)
    )
  `;
  ahorroListo = true;
}

const esTipo = (v: unknown): v is TipoDeSalida => TIPOS_DE_SALIDA.includes(v as TipoDeSalida);

/**
 * Todo lo que salió de la cuenta, por día y tipo, más las fotos y los saldos.
 *
 * El día a día solo llega desde el más viejo de los saldos que se cuadran; lo
 * anterior viene sumado en el día 1 de su mes, que para las barras es igual de
 * bueno y evita traer un año de filas en cada carga del Plan (la base es la
 * gratuita de Neon, y su cupo ya se agotó una vez).
 *
 * Lo que NO entra:
 *  - Los abonos a una deuda enganchada a un pago mensual: ese dinero ya es el
 *    recibo pagado.
 *  - Las deudas en la papelera: borrar es «como si no existiera».
 *  - Los cargos e intereses de una tarjeta: suben lo que debes, pero el
 *    dinero sale de la cuenta al abonar.
 */
async function leerDatos(userId: string): Promise<DatosDeAhorro> {
  const tz = APP_TZ;
  const [salidaRows, congeladoRows, saldoRows] = await Promise.all([
    sql`
      WITH corte AS (
        SELECT COALESCE(
          (SELECT TO_CHAR(dia, 'YYYY-MM-DD') FROM ahorro_saldos
            WHERE user_id = ${userId} ORDER BY dia DESC OFFSET ${SALDOS_QUE_SE_CUADRAN - 1} LIMIT 1),
          (SELECT TO_CHAR(MIN(dia), 'YYYY-MM-DD') FROM ahorro_saldos WHERE user_id = ${userId}),
          '9999-12-31'
        ) AS c
      ),
      eventos AS (
        SELECT
          TO_CHAR(CASE WHEN v.date = DATE_TRUNC('day', v.date AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                       THEN v.date AT TIME ZONE 'UTC'
                       ELSE v.date AT TIME ZONE ${tz}::text END, 'YYYY-MM-DD') AS d,
          CASE WHEN v.kind = 'grocery' THEN 'super' ELSE 'fuera' END AS tipo,
          COALESCE(t.paid_with_credit, false) AS con_tarjeta,
          v.amount AS total,
          v.amount * COALESCE(v.business_share, 0) / 100 AS negocio
        FROM trip_kind_amounts v
        JOIN shopping_trips t ON t.id = v.trip_id
        WHERE v.user_id = ${userId}
        UNION ALL
        -- paid_at es TIMESTAMP sin zona, en hora UTC.
        SELECT
          TO_CHAR(CASE WHEN r.paid_at = DATE_TRUNC('day', r.paid_at) THEN r.paid_at
                       ELSE (r.paid_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text END, 'YYYY-MM-DD'),
          'recibo',
          COALESCE(r.payment_method, p.payment_method, '') = 'credit_card',
          COALESCE(r.actual_amount, r.amount),
          COALESCE(r.actual_amount, r.amount) * COALESCE(p.business_share, 0) / 100
        FROM payment_records r
        JOIN monthly_payments p ON p.id = r.payment_id
        WHERE r.user_id = ${userId} AND r.status = 'paid' AND r.paid_at IS NOT NULL
        UNION ALL
        SELECT
          TO_CHAR(CASE WHEN m.occurred_at = DATE_TRUNC('day', m.occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                       THEN m.occurred_at AT TIME ZONE 'UTC'
                       ELSE m.occurred_at AT TIME ZONE ${tz}::text END, 'YYYY-MM-DD'),
          'tarjeta',
          false,
          m.amount,
          m.amount * COALESCE(d.business_share, 0) / 100
        FROM debt_movements m
        JOIN debts d ON d.id = m.debt_id
        WHERE m.user_id = ${userId} AND m.kind = 'payment'
          AND d.linked_payment_id IS NULL
          AND COALESCE(d.status, 'active') <> 'archived'
      )
      SELECT CASE WHEN e.d > corte.c THEN e.d ELSE LEFT(e.d, 7) || '-01' END AS dia,
             e.tipo,
             e.con_tarjeta,
             COALESCE(SUM(e.total), 0) AS total,
             COALESCE(SUM(e.negocio), 0) AS negocio
        FROM eventos e CROSS JOIN corte
       GROUP BY 1, 2, 3
       ORDER BY 1
    `,
    // Solo las fotos de fuentes que siguen existiendo: borrar una fuente es
    // «esto nunca entró», y se lleva sus meses.
    sql`
      SELECT f.income_id, f.mes, f.monto, f.negocio
        FROM ahorro_ingresos_fijos f
        JOIN finance_income_sources s ON s.id = f.income_id AND s.user_id = f.user_id
       WHERE f.user_id = ${userId}
    `,
    sql`
      SELECT id, TO_CHAR(dia, 'YYYY-MM-DD') AS dia, monto
        FROM ahorro_saldos
       WHERE user_id = ${userId}
       ORDER BY dia ASC
    `,
  ]);

  const salidas: SalidaDelDia[] = [];
  for (const raw of salidaRows as Record<string, unknown>[]) {
    if (!esTipo(raw.tipo)) continue;
    salidas.push({
      dia: String(raw.dia),
      tipo: raw.tipo,
      conTarjeta: raw.con_tarjeta === true,
      total: num(raw.total),
      negocio: num(raw.negocio),
    });
  }
  const congelados: IngresoFijoCongelado[] = (congeladoRows as Record<string, unknown>[]).map((r) => ({
    incomeId: String(r.income_id),
    mes: String(r.mes).trim(),
    monto: num(r.monto),
    negocio: num(r.negocio),
  }));
  const saldos: SaldoReal[] = (saldoRows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    dia: String(r.dia),
    monto: num(r.monto),
  }));

  return { salidas, congelados, saldos, hoy: hoyEnMiami() };
}

/**
 * Guarda la foto del ingreso fijo de los meses que ya cerraron y no la tenían.
 *
 * Escribe al leer, como el devengo de intereses: el primer Plan del mes es el
 * que cierra el anterior. `ON CONFLICT` sobre la clave primaria, así que dos
 * cargas a la vez no duplican nada.
 */
async function congelarMesesCerrados(
  userId: string,
  incomes: readonly IncomeSource[],
  datos: DatosDeAhorro,
): Promise<DatosDeAhorro> {
  const nuevos = fijosPorCongelar(incomes, datos.congelados, datos.hoy);
  if (nuevos.length === 0) return datos;
  for (const f of nuevos) {
    await sql`
      INSERT INTO ahorro_ingresos_fijos (user_id, income_id, mes, monto, negocio)
      VALUES (${userId}, ${f.incomeId}, ${f.mes}, ${f.monto}, ${f.negocio})
      ON CONFLICT (user_id, income_id, mes) DO NOTHING
    `;
  }
  return { ...datos, congelados: [...datos.congelados, ...nuevos] };
}

/**
 * Primera mitad de la carga: lo que no depende de los ingresos. Va aparte para
 * que el Plan la lance en paralelo con el resto de sus consultas.
 */
export async function leerAhorro(userId: string): Promise<DatosDeAhorro> {
  await ensureAhorroSchema();
  return leerDatos(userId);
}

/**
 * Segunda mitad, ya con los ingresos: congela lo que cerró y calcula los dos
 * ámbitos.
 *
 * Si la foto no se puede guardar, el cálculo sigue con las cifras de hoy: es
 * lo mismo que vería sin ella, y el Plan no se cae por un afinado.
 */
export async function completarAhorro(
  userId: string,
  incomes: readonly IncomeSource[],
  leidos: DatosDeAhorro,
): Promise<AhorroDelPlan> {
  const datos = await congelarMesesCerrados(userId, incomes, leidos).catch(() => leidos);
  return {
    personal: resumirAhorro(datos, incomes, { soloPersonal: true }),
    completo: resumirAhorro(datos, incomes, { soloPersonal: false }),
  };
}

/**
 * Apunta lo que el usuario tiene un día. Uno por día: repetirlo lo corrige.
 */
export async function apuntarSaldo(
  userId: string,
  saldo: { id: string; dia: string; monto: number },
): Promise<SaldoReal> {
  await ensureAhorroSchema();
  const rows = await sql`
    INSERT INTO ahorro_saldos (id, user_id, dia, monto)
    VALUES (${saldo.id}, ${userId}, ${saldo.dia}::date, ${saldo.monto})
    ON CONFLICT (user_id, dia) DO UPDATE SET monto = EXCLUDED.monto, created_at = now()
    RETURNING id, TO_CHAR(dia, 'YYYY-MM-DD') AS dia, monto
  `;
  const r = rows[0] as Record<string, unknown>;
  return { id: String(r.id), dia: String(r.dia), monto: num(r.monto) };
}

/** Borra un saldo. `false` si no era del usuario o ya no estaba. */
export async function borrarSaldo(userId: string, id: string): Promise<boolean> {
  await ensureAhorroSchema();
  const rows = await sql`DELETE FROM ahorro_saldos WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
  return rows.length > 0;
}

/** El primer día del mes siguiente, YYYY-MM-DD. */
function mesSiguiente(mes: string): string {
  const [y, m] = mes.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/**
 * Los tickets de un mes, del más nuevo al más viejo, con su marca de tarjeta.
 *
 * Se piden un día de más por cada lado y se recorta con el día ya leído en su
 * zona: un ticket del 31 a las 22:00 de Miami es del 1 en UTC.
 */
export async function ticketsDelMes(userId: string, mes: string): Promise<TicketDelMes[]> {
  await ensureAhorroSchema();
  const tz = APP_TZ;
  const rows = await sql`
    SELECT t.id, t.store_name, t.kind, t.total_spent, t.paid_with_credit,
           TO_CHAR(CASE WHEN t.date = DATE_TRUNC('day', t.date AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                        THEN t.date AT TIME ZONE 'UTC'
                        ELSE t.date AT TIME ZONE ${tz}::text END, 'YYYY-MM-DD') AS dia
      FROM shopping_trips t
     WHERE t.user_id = ${userId}
       AND t.date >= (${`${mes}-01`}::date - 1)
       AND t.date < (${mesSiguiente(mes)}::date + 1)
     ORDER BY t.date DESC
  `;
  return (rows as Record<string, unknown>[])
    .map((r) => ({
      id: String(r.id),
      dia: String(r.dia),
      tienda: String(r.store_name ?? '').trim() || 'Sin nombre',
      tipo: normalizeExpenseKind(r.kind),
      total: num(r.total_spent),
      conTarjeta: r.paid_with_credit === true,
    }))
    .filter((t) => t.dia.startsWith(mes));
}
