'use client';

import Icono from '@/components/ui/Icono';
import { motion } from 'framer-motion';
import { PencilSquareIcon, TrashIcon, PlusCircleIcon, CheckCircleIcon } from '@heroicons/react/24/solid';
import { haptic } from '@/lib/haptic';
import type { GoalProjection } from '@/lib/finance-engine';
import { FEASIBILITY_META, KIND_META, fmtMoney, fmtMoneyFine, formatDateKey } from './finance-ui';

interface Props {
  readonly goal: GoalProjection;
  readonly index: number;
  readonly onContribute: () => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onComplete: () => void;
  /**
   * El asa para arrastrar la tarjeta, si la lista es reordenable.
   *
   * Llega desde fuera y no se dibuja aquí porque el arrastre lo gobierna la
   * lista —es la que sabe qué tarjeta va antes que cuál—; la tarjeta solo le
   * presta el sitio en la cabecera.
   */
  readonly dragHandle?: React.ReactNode;
  /**
   * Hay tarjetas en Deudas a las que esta meta de deuda podría engancharse.
   * Sin enganche, la meta y la tarjeta piden dinero por separado para la
   * misma deuda.
   */
  readonly puedeEnlazar?: boolean;
  /**
   * La deuda que esta meta persigue, cuando se ve clara (`sugerirDeudaParaMeta`).
   * Con ella el enlace es un toque, sin pasar por el formulario.
   */
  readonly sugerencia?: { readonly id: string; readonly name: string } | null;
  readonly onLink?: (debtId: string) => void;
}

/**
 * «faltan 1 dias», o «fecha vencida» el mismo día de la fecha: así lo decía.
 * Ahora: hoy, mañana, faltan N días, o cuánto hace que venció.
 */
function cuandoVence(goal: GoalProjection): string {
  if (!goal.targetDate) return 'Sin fecha límite';
  const fecha = `${formatDateKey(goal.targetDate, true)}`;
  const d = goal.daysLeft;
  if (d === null) return fecha;
  if (d < 0) return `${fecha} · venció hace ${-d} ${d === -1 ? 'día' : 'días'}`;
  if (d === 0) return `${fecha} · vence hoy`;
  if (d === 1) return `${fecha} · vence mañana`;
  return `${fecha} · faltan ${d} días`;
}

/** Queda menos de un mes (o nada): lo que falta se necesita entero, no «al mes». */
function sinMesPorDelante(goal: GoalProjection): boolean {
  return goal.monthsLeft !== null && goal.monthsLeft < 1;
}

/** La línea de diagnóstico, para cada situación en sus propias palabras. */
function Diagnostico({ goal }: { readonly goal: GoalProjection }) {
  const fecha = goal.targetDate ? formatDateKey(goal.targetDate, true) : null;
  if (goal.cuotaTarjeta !== null) {
    return goal.shortfallMonthly > 0 ? (
      <span>
        La cuota de la tarjeta (<strong className="text-black">{fmtMoneyFine(goal.cuotaTarjeta)}</strong>) no llega:
        faltan <strong className="text-black">{fmtMoneyFine(goal.shortfallMonthly)}</strong> al mes
        {fecha && ` para el ${fecha}`}.
      </span>
    ) : (
      <span>La cuota de la tarjeta la liquida a tiempo: no hace falta apartar nada más.</span>
    );
  }
  if (goal.daysLeft !== null && goal.daysLeft < 0) {
    return (
      <span>
        La fecha pasó y faltan <strong className="text-black">{fmtMoney(goal.remaining)}</strong>. Ponle una fecha nueva.
      </span>
    );
  }
  if (sinMesPorDelante(goal)) {
    return goal.allocatedMonthly + 0.01 >= goal.remaining ? (
      <span>El plan de este mes cubre lo que falta.</span>
    ) : (
      <span>
        Faltan <strong className="text-black">{fmtMoney(goal.remaining)}</strong>
        {goal.daysLeft === 0 ? ' hoy' : fecha ? ` antes del ${fecha}` : ''}.
      </span>
    );
  }
  if (goal.shortfallMonthly > 0) {
    return (
      <span>
        Te faltan <strong className="text-black">{fmtMoneyFine(goal.shortfallMonthly)}</strong> al mes.
        {goal.projectedDate && ` A este ritmo la lograrías el ${formatDateKey(goal.projectedDate, true)}`}
        {goal.monthsLate > 0 && ` (${goal.monthsLate} ${goal.monthsLate === 1 ? 'mes' : 'meses'} tarde).`}
      </span>
    );
  }
  return (
    <span>
      Aparta <strong className="text-black">{fmtMoneyFine(goal.requiredWeekly)}</strong> por semana
      {goal.requiredDaily > 0 && ` o ${fmtMoneyFine(goal.requiredDaily)} al día`} y llegas a tiempo.
    </span>
  );
}

const RADIUS = 34;
const CIRC = 2 * Math.PI * RADIUS;

function ProgressRing({ pct, color, emoji }: { readonly pct: number; readonly color: string; readonly emoji: string }) {
  return (
    <div className="relative w-20 h-20 shrink-0">
      <svg viewBox="0 0 80 80" className="w-full h-full -rotate-90" aria-hidden="true">
        <circle cx="40" cy="40" r={RADIUS} fill="none" stroke="var(--surface-3)" strokeWidth="7" />
        <motion.circle
          cx="40"
          cy="40"
          r={RADIUS}
          fill="none"
          stroke={color}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={CIRC}
          initial={{ strokeDashoffset: CIRC }}
          animate={{ strokeDashoffset: CIRC - (Math.min(pct, 100) / 100) * CIRC }}
          transition={{ duration: 1, ease: [0.22, 0.61, 0.36, 1] }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-lg leading-none" aria-hidden="true"><Icono e={emoji} className="h-5 w-5" /></span>
        <span className="text-[11px] font-black text-black tabular-nums mt-0.5">{Math.round(pct)}%</span>
      </div>
    </div>
  );
}


export default function GoalCard({ goal, index, onContribute, onEdit, onDelete, onComplete, dragHandle, puedeEnlazar, sugerencia = null, onLink }: Props) {
  const meta = KIND_META[goal.kind];
  const feas = FEASIBILITY_META[goal.feasibility];
  const done = goal.feasibility === 'done';

  return (
    /* Aquí había un gesto de deslizar con una capa detrás que decía «Aportar»
       y «Eliminar». La tarjeta es translúcida (`bg-sky-50/70`), así que esa capa
       se transparentaba SIEMPRE —no solo al arrastrar— y esas dos palabras
       aparecían impresas encima de «Falta» y «Plan asignado». Además el gesto
       duplicaba, escondidos, los tres botones que ya están abajo a la vista.
       Mismo criterio que en Pagos y en Deudas. */
    <div className="relative rounded-3xl">
    {/* `layout` se apaga cuando la lista es reordenable: ahí la animación de
        posición la lleva el contenedor que arrastra, y dos capas animando lo
        mismo hacen temblar la tarjeta bajo el dedo. */}
    <motion.article
      layout={!dragHandle}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.06, type: 'spring', stiffness: 260, damping: 26 }}
      className="relative rounded-3xl border border-sky-100 bg-sky-50/70 shadow-sm overflow-hidden"
    >
      {/* Encabezado pastel */}
      <div className={`bg-linear-to-br ${meta.gradient} px-4 py-4`}>
        <div className="flex items-center gap-4">
          <ProgressRing pct={goal.percentComplete} color={meta.ring} emoji={goal.emoji || meta.emoji} />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-black text-black truncate">{goal.name}</h3>
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${feas.chip}`}>
                <Icono e={feas.icon} className="h-4 w-4" />{' '}{feas.label}
              </span>
            </div>
            <p className="text-sm font-bold text-slate-700 tabular-nums mt-1">
              {fmtMoney(goal.savedAmount)}
              <span className="text-slate-500 font-medium"> de {fmtMoney(goal.targetAmount)}</span>
            </p>
            <p className="text-[11px] text-[var(--ink-muted)] mt-0.5">{cuandoVence(goal)}</p>
          </div>

          {dragHandle}
        </div>
      </div>

      {/* Números del plan */}
      <div className="px-4 py-3 grid grid-cols-3 gap-2 border-b border-sky-100">
        {[
          { label: 'Falta', value: fmtMoney(goal.remaining), tone: 'text-black' },
          {
            // Con menos de un mes, «al mes» no significa nada: hace falta todo.
            label: sinMesPorDelante(goal) && goal.remaining > 0 ? 'Necesitas ya' : 'Necesitas/mes',
            value: fmtMoneyFine(goal.requiredMonthly),
            tone: 'text-black',
          },
          {
            // Enlazada a una tarjeta, lo que paga es la cuota de la tarjeta.
            label: goal.cuotaTarjeta !== null ? 'Cuota tarjeta' : 'Plan asigna',
            value: fmtMoneyFine(goal.allocatedMonthly),
            tone: goal.allocatedMonthly > 0 ? 'text-black' : 'text-slate-400',
          },
        ].map((cell) => (
          <div key={cell.label} className="text-center">
            <p className="text-[11px] text-slate-400 font-bold">{cell.label}</p>
            <p className={`text-sm font-black tabular-nums ${cell.tone}`}>{cell.value}</p>
          </div>
        ))}
      </div>

      {/* Diagnóstico */}
      {!done && (
        <div className="px-4 py-2.5 text-xs text-slate-600 bg-[var(--surface-2)]">
          <Diagnostico goal={goal} />
        </div>
      )}

      {/* Una meta de deuda suelta repite una tarjeta de Deudas: las dos piden
          dinero para lo mismo. Enlazarla la mueve con cada abono y hace que el
          plan la pague con la cuota de la tarjeta. */}
      {!done && goal.kind === 'debt' && !goal.debtId && sugerencia && onLink ? (
        <div className="flex items-center gap-3 border-t border-sky-100 bg-[var(--surface-2)] px-4 py-2.5">
          <p className="flex-1 text-xs text-slate-600">
            ¿Es <strong className="font-bold text-black">{sugerencia.name}</strong>? Enlázala y se moverá con cada abono.
          </p>
          <button
            type="button"
            onClick={() => { haptic(8); onLink(sugerencia.id); }}
            className="shrink-0 rounded-full bg-sky-500 px-3 py-1 text-xs font-bold text-white shadow-sm transition active:scale-95"
          >
            Enlazar
          </button>
        </div>
      ) : !done && puedeEnlazar && goal.kind === 'debt' && !goal.debtId && (
        <div className="flex items-center gap-3 border-t border-sky-100 bg-[var(--surface-2)] px-4 py-2.5">
          <p className="flex-1 text-xs text-slate-600">
            ¿Es una de tus tarjetas? Enlázala y el plan no contará la deuda dos veces.
          </p>
          <button
            type="button"
            onClick={() => { haptic(8); onEdit(); }}
            className="shrink-0 rounded-full bg-[var(--surface-2)] px-3 py-1 text-xs font-bold text-sky-700 shadow-sm"
          >
            Enlazar
          </button>
        </div>
      )}

      {/* Acciones */}
      <div className="px-3 py-2.5 flex items-center gap-2">
        <button
          type="button"
          onClick={() => { haptic(10); onContribute(); }}
          className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-2xl bg-linear-to-r from-sky-400 to-blue-400 hover:from-sky-500 hover:to-blue-500 text-white text-xs font-bold shadow-sm transition"
        >
          <PlusCircleIcon className="w-4 h-4" />
          {/* Una meta enganchada a una tarjeta no se aporta: se abona la
              tarjeta, y la meta se mueve sola. Ofrecer «Aportar» aqui seria
              un boton que no mueve nada, que es peor que no tenerlo. */}
          {goal.debtId ? 'Abonar la tarjeta' : 'Aportar'}
        </button>
        {done && (
          <button
            type="button"
            onClick={() => { haptic([12, 20, 12]); onComplete(); }}
            title="Marcar como lograda"
            aria-label="Marcar como lograda"
            className="p-2.5 rounded-2xl bg-sky-50 text-sky-600 hover:bg-sky-100 transition"
          >
            <CheckCircleIcon className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={() => { haptic(8); onEdit(); }}
          title="Editar meta"
          aria-label="Editar meta"
          className="p-2.5 rounded-2xl bg-[var(--surface-2)] text-slate-500 hover:bg-slate-100 transition"
        >
          <PencilSquareIcon className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => { haptic(14); onDelete(); }}
          title="Eliminar meta"
          aria-label="Eliminar meta"
          className="p-2.5 rounded-2xl bg-[var(--surface-2)] text-slate-400 hover:text-blue-500 hover:bg-blue-50 transition"
        >
          <TrashIcon className="w-4 h-4" />
        </button>
      </div>
    </motion.article>
    </div>
  );
}
