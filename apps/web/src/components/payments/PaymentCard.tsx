'use client';

import Icono from '@/components/ui/Icono';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type React from 'react';
import type { MonthlyPayment } from '@foody/types';
import Markdown from '@/components/ui/Markdown';
import PaymentDetailSheet from '@/components/payments/PaymentDetailSheet';
import MarkPaidModal, { type AppliedPayment } from '@/components/payments/MarkPaidModal';
import { daysUntilNextDue, nextDueDate } from '@/lib/payment-cycle';
import { scopeOf } from '@/lib/expense-scope';
import { formatMonthShort, mesDelCiclo } from '@/lib/payment-aggregates';
import { FREQUENCY_LABEL, isDueInMonth, monthlyCost, normalizeFrequency } from '@/lib/payment-frequency';
import { tocaEsteMes } from '@/lib/importe-del-mes';
import { alDia, diasDelMes } from '@/lib/apartar-al-dia';
import { estaPausado } from '@/lib/pausa-pagos';
interface Props {
  readonly payment: MonthlyPayment;
  readonly autoOpen?: boolean;
  readonly onDeleted?: (id: string) => void;
  readonly onUpdated?: (p: MonthlyPayment) => void;
  readonly onSnoozed?: (id: string, snoozedUntil: string) => void;
}

type Urgency = 'overdue' | 'today' | 'urgent' | 'upcoming' | 'normal';

const CATEGORY_ICONS: Record<string, string> = {
  utilities: '💡',
  subscriptions: '📱',
  rent: '🏠',
  insurance: '🛡️',
  internet: '🌐',
  phone: '📞',
  streaming: '🎬',
  other: '💰',
};

function dayLabel(days: number): string {
  return `${days} día${days === 1 ? '' : 's'}`;
}

/** Short human date for the next due day, e.g. "15 may". */
function formatNextDue(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' }).format(d);
}

function getUrgency(isPaid: boolean, daysUntilDue: number): Urgency {
  if (isPaid) return 'normal';
  if (daysUntilDue < 0) return 'overdue';
  if (daysUntilDue === 0) return 'today';
  if (daysUntilDue <= 3) return 'urgent';
  if (daysUntilDue <= 7) return 'upcoming';
  return 'normal';
}

/**
 * Una sola gama azul: la urgencia se lee en la INTENSIDAD, no en el matiz.
 * Cuanto más oscuro, más urgente. Lo pagado se apaga hasta casi desaparecer,
 * que es exactamente la jerarquía que interesa: lo pendiente destaca solo.
 */
function corre(urgency: Urgency): boolean {
  return urgency === 'overdue' || urgency === 'today' || urgency === 'urgent';
}

function getCircleColor(urgency: Urgency, isPaid: boolean): string {
  // Marino lleno solo lo que urge; lo demás, el tinte suave del tema.
  if (!isPaid && corre(urgency)) return 'var(--color-brand-600)';
  return 'var(--accent-soft)';
}

function getUrgencyBadge(urgency: Urgency, daysUntilDue: number): string {
  if (urgency === 'overdue') return `Venció hace ${dayLabel(Math.abs(daysUntilDue))}`;
  if (urgency === 'today') return 'Vence hoy';
  return `En ${dayLabel(daysUntilDue)}`;
}

function getUrgencyBadgeCls(urgency: Urgency): string {
  if (urgency === 'overdue') return 'bg-blue-100 text-blue-700';
  if (urgency === 'today') return 'bg-blue-100 text-blue-600';
  if (urgency === 'urgent') return 'bg-sky-100 text-sky-600';
  if (urgency === 'upcoming') return 'bg-blue-100 text-blue-600';
  return 'bg-white/70 text-slate-500';
}

function renderStatusBadge(
  isPaid: boolean,
  isSnoozed: boolean,
  urgency: Urgency,
  daysUntilDue: number,
  venceEl: string | null = null,
): React.ReactNode {
  // Un recibo cada 6 meses en un mes que no le toca va «al día», pero decir
  // «Pagado este mes» era mentir: no se pagó nada, no había nada que pagar.
  // Lo que importa de él es cuándo le toca.
  if (venceEl) {
    return (
      <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-white/70 text-slate-500">
        Vence el {venceEl}
      </span>
    );
  }
  if (isPaid) {
    return (
      <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-sky-100 text-sky-700">
        ✓ Pagado este mes
      </span>
    );
  }
  if (isSnoozed) {
    // ⏰ como su botón, «⏰ Posponer 3d». Llevaba ⏸, que ahora es la pausa:
    // dos estados distintos con el mismo icono en la misma lista.
    return (
      <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-white/70 text-slate-500">
        Pospuesto 3 días
      </span>
    );
  }
  return (
    <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${getUrgencyBadgeCls(urgency)}`}>
      {getUrgencyBadge(urgency, daysUntilDue)}
    </span>
  );
}

/** «19 abr 2027», o null si no hay fecha. */
function fechaCorta(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

function getSnoozeBtnLabel(pending: boolean, error: boolean): string {
  if (pending) return 'Posponiendo...';
  if (error) return '❌ Error, intenta de nuevo';
  return 'Posponer 3d';
}

export default function PaymentCard({ payment, autoOpen, onDeleted, onUpdated, onSnoozed }: Props) {
  const [, startTransition] = useTransition();
  const [isSnoozePending, startSnoozeTransition] = useTransition();
  const [isPaid, setIsPaid] = useState(payment.isPaidThisMonth);
  const [isSnoozed, setIsSnoozed] = useState(
    payment.snoozedUntil != null && new Date(payment.snoozedUntil) > new Date(),
  );
  const [currentPayment, setCurrentPayment] = useState<MonthlyPayment>(payment);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [markPaidOpen, setMarkPaidOpen] = useState(false);
  const [snoozeError, setSnoozeError] = useState(false);
  const [justPaid, setJustPaid] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoOpen) return;
    const timer = setTimeout(() => {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setSheetOpen(true);
    }, 300);
    return () => clearTimeout(timer);
  }, [autoOpen]);

  const icon = CATEGORY_ICONS[currentPayment.category ?? 'other'] ?? '💰';
  const scope = scopeOf(currentPayment.businessShare ?? 0);
  /**
   * En pausa, el recibo no cuenta en el mes (lib/pausa-pagos.ts): la tarjeta
   * no tiene nada que reclamar ni cuenta atrás que enseñar. Lo atrasado de
   * antes de pausar sí se sigue viendo, porque se sigue debiendo.
   */
  const pausado = estaPausado(currentPayment);
  const pausadoDesde = pausado ? formatNextDue(currentPayment.pausedAt ?? undefined) : null;
  // Normalizada y no leida en crudo: un pago guardado antes de que existiera
  // la frecuencia no la trae, y buscar su etiqueta a ciegas tumbaba la lista
  // entera con un `undefined`.
  const frequency = normalizeFrequency(currentPayment.frequency);
  const urgency = getUrgency(isPaid, currentPayment.daysUntilDue);
  const circleColor = pausado ? 'var(--surface-3)' : getCircleColor(urgency, isPaid);
  const circuloLleno = !pausado && !isPaid && corre(urgency);
  const showQuickActions = !isPaid && !isSnoozed && !pausado;
  const nextDueLabel = formatNextDue(currentPayment.nextDueDate);
  const unpaidMonths = currentPayment.unpaidMonths ?? [];
  const venceOtroMes = !tocaEsteMes(currentPayment, new Date());
  /**
   * Lo que este recibo cuesta por día: lo que cuesta al mes entre los días
   * del mes (lib/apartar-al-dia.ts). Es un dato fijo del recibo, como su
   * importe, así que sale igual pendiente, pagado o pospuesto; y es la misma
   * cifra que se suma en «Al día», arriba de la lista.
   */
  const diario = alDia(currentPayment.amount, currentPayment.frequency, diasDelMes());

  const togglePaid = useCallback(() => {
    // Con atrasos, el botón paga: el servidor salda el más antiguo
    // (mesQueSalda) aunque este mes ya esté pagado, y eso es lo que se debe.
    // Fuera de su mes, lo que se paga o se desmarca es el próximo cobro
    // (mesDelCiclo). Si no está pagado por adelantado no hay nada que
    // desmarcar, así que el botón lo paga en vez de mandar un DELETE vacío.
    const atrasos = currentPayment.unpaidMonths ?? [];
    if (!isPaid || atrasos.length > 0 || (venceOtroMes && !currentPayment.cicloPagado)) {
      // Opening the modal collects method + bank + amount, then POSTs.
      setMarkPaidOpen(true);
      return;
    }
    startTransition(async () => {
      const res = await fetch(`/api/payments/${currentPayment.id}/mark-paid`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({})) as { removed?: boolean; amount?: number };
        const removedAmount = body.removed && typeof body.amount === 'number' ? body.amount : 0;
        const removedCount = body.removed ? 1 : 0;
        const now = new Date();
        const curMonth = now.getMonth() + 1;
        const curYear = now.getFullYear();
        const stillUnpaid = [...(currentPayment.unpaidMonths ?? [])];
        // Sin el registro, la tarjeta queda como la deja el servidor
        // (buildPaymentAggregates): pendiente si este mes toca cobrar, al día
        // si no. Antes quedaba siempre pendiente, y un semestral desmarcado
        // fuera de su mes pedía un pago que no le tocaba.
        const cobraEsteMes = isDueInMonth(frequency, currentPayment.anchorMonth, curMonth);
        // Vuelve a estar impagado si su dia ya paso Y este mes le tocaba
        // cobrar: en un semestral, desmarcar en un mes sin cobro no puede
        // inventar una deuda que no existe.
        if (
          cobraEsteMes &&
          daysUntilNextDue(currentPayment.dueDay, false, new Date(), frequency, currentPayment.anchorMonth) < 0 &&
          !stillUnpaid.some((u) => u.month === curMonth && u.year === curYear)
        ) {
          stillUnpaid.push({ month: curMonth, year: curYear });
        }
        // Lo mismo que quita el servidor: el pago de este mes si lo hay (fuera
        // de su mes puede haberlo, apuntado antes de que «Pagado» cayera en su
        // mes); si no, el del próximo cobro pagado por adelantado.
        const quitoEsteMes = cobraEsteMes || currentPayment.currentRecord != null;
        // En su mes de cobro, el del ciclo ES el de este mes.
        const cicloPagado = quitoEsteMes && !cobraEsteMes ? Boolean(currentPayment.cicloPagado) : false;
        const next: MonthlyPayment = {
          ...currentPayment,
          // Si se quedaba el de este mes, los totales lo seguían dando por pagado.
          currentRecord: quitoEsteMes ? undefined : currentPayment.currentRecord,
          cicloPagado,
          isPaidThisMonth: !cobraEsteMes,
          daysUntilDue: daysUntilNextDue(currentPayment.dueDay, !cobraEsteMes, new Date(), frequency, currentPayment.anchorMonth, cicloPagado),
          nextDueDate: nextDueDate(currentPayment.dueDay, !cobraEsteMes, new Date(), frequency, currentPayment.anchorMonth, cicloPagado).toISOString(),
          unpaidMonths: stillUnpaid,
          missedMonths: stillUnpaid.length,
          accumulatedDebt: stillUnpaid.length * currentPayment.amount,
          totalPaidAllTime: Math.max(0, (currentPayment.totalPaidAllTime ?? 0) - removedAmount),
          paidCountAllTime: Math.max(0, (currentPayment.paidCountAllTime ?? 0) - removedCount),
        };
        setIsPaid(!cobraEsteMes);
        setCurrentPayment(next);
        onUpdated?.(next);
      }
    });
  }, [currentPayment, isPaid, venceOtroMes, onUpdated]);

  const handleMarkPaidConfirmed = useCallback((applied: AppliedPayment) => {
    const now = new Date();
    // A payment with accumulated debt settles the OLDEST month, so the current
    // cycle only flips to "paid" when the settled month is the current one.
    const settledCurrentMonth =
      applied.month === now.getMonth() + 1 && applied.year === now.getFullYear();
    const nowPaid = settledCurrentMonth || currentPayment.isPaidThisMonth;
    const stillUnpaid = (currentPayment.unpaidMonths ?? []).filter(
      (u) => !(u.month === applied.month && u.year === applied.year),
    );
    // Con atrasos, el pago salda el más antiguo y el ciclo sigue sin pagar.
    const ciclo = mesDelCiclo(now, frequency, currentPayment.anchorMonth ?? null);
    const pagoElCiclo = applied.month === ciclo.month && applied.year === ciclo.year;
    const cicloPagado = Boolean(currentPayment.cicloPagado) || pagoElCiclo;
    const next: MonthlyPayment = {
      ...currentPayment,
      cicloPagado,
      isPaidThisMonth: nowPaid,
      // Pagado por adelantado, la cuenta atrás va al cobro siguiente.
      daysUntilDue: daysUntilNextDue(currentPayment.dueDay, nowPaid, new Date(), frequency, currentPayment.anchorMonth, cicloPagado),
      nextDueDate: nextDueDate(currentPayment.dueDay, nowPaid, new Date(), frequency, currentPayment.anchorMonth, cicloPagado).toISOString(),
      unpaidMonths: stillUnpaid,
      missedMonths: stillUnpaid.length,
      accumulatedDebt: stillUnpaid.length * currentPayment.amount,
      totalPaidAllTime: (currentPayment.totalPaidAllTime ?? 0) + applied.amount,
      paidCountAllTime: (currentPayment.paidCountAllTime ?? 0) + 1,
      lastPaidAt: now.toISOString(),
    };
    setCurrentPayment(next);
    setIsPaid(nowPaid);
    setJustPaid(true);
    onUpdated?.(next);
  }, [currentPayment, onUpdated]);

  const snooze = useCallback(() => {
    setSnoozeError(false);
    startSnoozeTransition(async () => {
      const res = await fetch(`/api/payments/${currentPayment.id}/snooze`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({})) as { snoozedUntil?: string };
        const snoozedUntil = body.snoozedUntil ?? new Date(Date.now() + 3 * 86_400_000).toISOString();
        setIsSnoozed(true);
        onSnoozed?.(currentPayment.id, snoozedUntil);
      } else {
        const body = await res.json().catch(() => ({})) as { message?: string };
        console.error('[snooze] error:', res.status, body.message);
        setSnoozeError(true);
      }
    });
  }, [currentPayment.id]);

  const handleUpdated = useCallback((updated: MonthlyPayment) => {
    setCurrentPayment(updated);
    // Editing history records can flip the current month between paid/unpaid.
    setIsPaid(updated.isPaidThisMonth);
    onUpdated?.(updated);
  }, [onUpdated]);

  const handleDeleted = useCallback(() => {
    onDeleted?.(currentPayment.id);
  }, [currentPayment.id, onDeleted]);

  /**
   * ¿Esta tarjeta tiene que avisar?
   *
   * Solo lo que de verdad está sin pagar y sin posponer: un pago ya hecho no
   * tiene nada que reclamar, y uno pospuesto es una decisión del usuario —
   * seguir insistiendo después de que dijo «más tarde» es no escucharle.
   *
   * `!justPaid` porque las dos animaciones se pisarían: ambas escriben la
   * propiedad `animation`, así que solo una puede correr. El brinco de «pagado»
   * gana ese instante; si el pago tenía meses atrasados y sigue debiendo el mes
   * en curso, al terminar el brinco el aviso vuelve solo.
   */
  const pulsePending = !isPaid && !isSnoozed && !justPaid && !pausado;

  return (
    <div ref={cardRef}>
      {/* Tocar la tarjeta abre el detalle. Marcar pagado se hace con el botón
          «✅ Pagado» de abajo, que está siempre a la vista.

          Aquí había un gesto de deslizar la tarjeta para marcarla pagada, con una
          capa detrás que decía «Marcar pagado». Se quitó por dos motivos. Uno: la
          tarjeta es translúcida (`bg-sky-50/70`), así que esa capa se
          transparentaba SIEMPRE —no solo al arrastrar— y dejaba un texto fantasma
          encima del nombre de cada pago. Dos: con ratón, `drag="x"` solo hacía
          bailar la tarjeta de lado a lado sin que eso significara nada. Y el
          gesto no aportaba capacidad alguna: duplicaba, escondido, un botón que
          ya está visible justo debajo. */}
      <button
        type="button"
        onClick={() => setSheetOpen(true)}
        onAnimationEnd={(e) => { if (e.animationName === 'foody-pop') setJustPaid(false); }}
        className={`relative w-full text-left flex flex-col bg-sky-50/70 border border-sky-100 rounded-2xl p-5 shadow-sm hover:bg-white/70 active:scale-[0.98] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400${justPaid ? ' animate-pop' : ''}${pulsePending ? ' pulse-pending' : ''}`}
      >
        {/* Top row: icon + name + amount */}
        <div className="flex items-center gap-4">
          <div
            className="rounded-full flex items-center justify-center text-2xl shrink-0"
            style={{ backgroundColor: circleColor, width: '52px', height: '52px' }}
          >
            <Icono e={icon} className={`h-6 w-6 ${circuloLleno ? 'text-white' : ''}`} />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-black font-bold text-base truncate">{currentPayment.name}</p>
            {currentPayment.description && (
              <div className="text-slate-500 text-xs mt-0.5 line-clamp-1">
                <Markdown>{currentPayment.description}</Markdown>
              </div>
            )}
          </div>
          <div className="text-right shrink-0">
            <p className="text-black font-extrabold text-lg leading-tight">
              {currentPayment.isVariableAmount && (
                <span className="text-slate-400 mr-0.5" title="Monto variable">≈</span>
              )}
              {currentPayment.currency} {currentPayment.amount.toFixed(2)}
            </p>
            {/* El ciclo va aquí porque sin él dos recibos del mismo importe se
                ven idénticos aunque uno cueste seis veces menos al mes. En los
                mensuales no se dice: es lo normal y sería ruido en cada fila. */}
            <p className="text-slate-400 text-[11px]">
              {currentPayment.isVariableAmount ? 'Variable · ' : ''}
              Día {currentPayment.dueDay}
              {frequency === 'monthly' ? ' / mes' : ` · ${FREQUENCY_LABEL[frequency].toLowerCase()}`}
            </p>
            {frequency !== 'monthly' && (
              <p className="text-slate-400 text-[11px]">
                Son {currentPayment.currency}{' '}
                {monthlyCost(currentPayment.amount, frequency).toFixed(2)} al mes
              </p>
            )}
          </div>
        </div>

        {/* Bottom row: status badge + payment mode */}
        <div className="mt-4 flex items-center gap-2 flex-wrap">
          {pausado ? (
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-200/80 text-slate-600">
              ⏸ En pausa{pausadoDesde && ` desde ${pausadoDesde}`}
            </span>
          ) : (
            renderStatusBadge(
              isPaid,
              isSnoozed,
              urgency,
              currentPayment.daysUntilDue,
              venceOtroMes ? fechaCorta(currentPayment.nextDueDate) : null,
            )
          )}
          {/* El título da la cuenta: «USD 310.00 ÷ 31 días». En pausa no se
              aparta nada: no sale de la cuenta. */}
          {diario && !pausado && (
            <span
              className="text-xs font-semibold px-2.5 py-1 rounded-full bg-white/70 text-slate-700"
              title={`${currentPayment.currency} ${diario.alMes.toFixed(2)} ÷ ${diario.dias} días`}
            >
              {currentPayment.isVariableAmount && '≈'}{currentPayment.currency} {diario.porDia.toFixed(2)} al día
            </span>
          )}
          <span
            className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
              currentPayment.isAutoPay
                ? 'bg-sky-100 text-sky-700'
                : 'bg-white/70 text-slate-500'
            }`}
          >
            {currentPayment.isAutoPay ? 'Automático' : 'Manual'}
          </span>

          {/* El ámbito solo se anuncia cuando NO es personal: marcar cada gasto
              con «🏠 Personal» llenaría la pantalla de una etiqueta que se
              cumple casi siempre y no dice nada. */}
          {scope !== 'personal' && (
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-100 text-blue-700">
              {scope === 'business'
                ? 'Negocio'
                : `${Math.round(currentPayment.businessShare ?? 0)} % negocio`}
            </span>
          )}
        </div>

        {/* Lo atrasado, también con este mes pagado o sin cobro: son cosas
            distintas. Un automático con este mes ya cobrado y el anterior sin
            registrar (pasó con el día 31 en meses cortos) se veía «al día»,
            mientras el total de arriba sumaba su deuda sin decir de quién. */}
        {unpaidMonths.length > 0 && (
          <div className="mt-3 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-blue-700">
                Ya llevas acumulado
              </span>
              <span className="text-sm font-extrabold text-blue-700 shrink-0">
                {currentPayment.currency} {(unpaidMonths.length * currentPayment.amount).toFixed(2)}
              </span>
            </div>
            <p className="text-[11px] text-blue-600 mt-0.5">
              {unpaidMonths.length === 1 ? '1 mes sin pagar' : `${unpaidMonths.length} meses sin pagar`}
              {': '}
              {unpaidMonths.slice(0, 3).map((u) => formatMonthShort(u)).join(' · ')}
              {unpaidMonths.length > 3 && ` +${unpaidMonths.length - 3}`}
            </p>
          </div>
        )}

        {/* Next-payment banner — the cycle restarts after paying */}
        {isPaid && !pausado && currentPayment.daysUntilDue > 0 && (
          <div className="mt-3 flex items-center justify-between gap-2 bg-sky-50 border border-sky-200 rounded-xl px-3 py-2">
            <div className="flex items-center gap-1.5">
              <span className="text-base"><Icono e="🔄" className="h-4 w-4" /></span>
              <span className="text-xs font-semibold text-sky-700">
                Próximo pago
              </span>
            </div>
            <span className="text-sm font-bold text-sky-700">
              en {dayLabel(currentPayment.daysUntilDue)}
              {nextDueLabel && <span className="font-medium opacity-80"> · {nextDueLabel}</span>}
            </span>
          </div>
        )}
      </button>

      {/* Quick actions for urgent payments */}
      {showQuickActions && !isSnoozed && (
        <div className="flex gap-2 mt-2 px-1">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); togglePaid(); }}
            className="flex-1 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-600 active:scale-95 text-white text-sm font-semibold transition-all"
          >
            Pagado
          </button>
          <button
            type="button"
            disabled={isSnoozePending}
            onClick={(e) => { e.stopPropagation(); snooze(); }}
            className="flex-1 py-2.5 rounded-xl bg-white/70 hover:bg-slate-200 active:scale-95 text-slate-700 text-sm font-semibold transition-all disabled:opacity-60"
          >
            {getSnoozeBtnLabel(isSnoozePending, snoozeError)}
          </button>
        </div>
      )}

      {/* Detail sheet */}
      <PaymentDetailSheet
        payment={currentPayment}
        isPaid={isPaid}
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        onPaidToggle={togglePaid}
        onUpdated={handleUpdated}
        onDeleted={handleDeleted}
      />

      {/* Mark paid modal */}
      <MarkPaidModal
        payment={currentPayment}
        open={markPaidOpen}
        onClose={() => setMarkPaidOpen(false)}
        onConfirmed={handleMarkPaidConfirmed}
      />
    </div>
  );
}
