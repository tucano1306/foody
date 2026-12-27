'use client';

import Icono from '@/components/ui/Icono';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { PlusIcon, BriefcaseIcon, ArrowPathIcon, ChevronRightIcon } from '@heroicons/react/24/solid';
import { InformationCircleIcon } from '@heroicons/react/24/outline';
import { haptic } from '@/lib/haptic';
import { playSound } from '@/lib/sound';
import { burstAt, confettiRain } from '@/lib/fx';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import type { FinancePlanPayload } from '@/lib/finance-data';
import { buildFinancePlan, explainHealthScore, landsInMonth, personalOnlyInput } from '@/lib/finance-engine';
import type { AdviceAction, FinanceGoal, GoalKind, GoalProjection, PlanInput } from '@/lib/finance-engine';
import { topPlanChange } from '@/lib/plan-diff';
import { applyOrder, moveInOrder } from '@/lib/goal-order';
import { agruparPorTarjeta, sugerirDeudaParaMeta } from '@/lib/plan-tarjetas';
import { fechaQueProponeLaDeuda } from '@/lib/deuda-a-meta';
import { cardTitle } from '@/lib/card-payment';
import AbonoDeMeta, { cargarDestinoDelAbono, type DestinoAbierto } from './AbonoDeMeta';
import AdviceFeed from './AdviceFeed';
import BusinessPanel from './BusinessPanel';
import CashFlowCard from './CashFlowCard';
import AhorroCard from './AhorroCard';
import ContributeModal from './ContributeModal';
import DebtPanel from './DebtPanel';
import GoalReorderList from './GoalReorderList';
import GoalFormModal, { type GoalPayload } from './GoalFormModal';
import GrocerySpendCard from './GrocerySpendCard';
import HealthDetailSheet from './HealthDetailSheet';
import IncomeModal, { type IncomePayload } from './IncomeModal';
import OtherSpendCard from './OtherSpendCard';
import RepartoSheet from './RepartoSheet';
import { BTN_PRIMARY, BTN_SOFT, LABEL, NUM, fmtMoney, healthColor, healthLabel, palabraDelResto, todayKey } from './finance-ui';

interface Props {
  readonly initialData: FinancePlanPayload;
}

type Modal =
  | { kind: 'none' }
  /** `preset` abre el formulario con ese tipo de meta ya elegido. */
  | { kind: 'goal'; goal: FinanceGoal | null; preset?: GoalKind }
  | { kind: 'income' }
  | { kind: 'contribute'; goal: GoalProjection }
  /** El abono de una meta enganchada: se asienta en Deudas, no en la meta. */
  | { kind: 'abono'; destino: DestinoAbierto }
  /** A dónde va un cheque: el recién apuntado, o el que se escriba. */
  | { kind: 'reparto'; monto: number }
  /** Solo lectura: qué mide la nota de salud y de qué periodo habla. */
  | { kind: 'health' };

/** Atajos del estado vacío: tocar el tipo ES la instrucción. */
const GOAL_SHORTCUTS: readonly { id: string; kind: GoalKind; emoji: string; label: string }[] = [
  { id: 'trip', kind: 'trip', emoji: '✈️', label: 'Viaje' },
  { id: 'debt', kind: 'debt', emoji: '💳', label: 'Deuda' },
  { id: 'project', kind: 'project', emoji: '🏗️', label: 'Proyecto' },
  { id: 'purchase', kind: 'purchase', emoji: '🛍️', label: 'Compra' },
  { id: 'emergency', kind: 'emergency', emoji: '🛟', label: 'Fondo' },
];

const RADIUS = 52;
const CIRC = 2 * Math.PI * RADIUS;

/** «octubre»: la cabecera dice de qué mes son los ingresos que enseña. */
const MES_DEL_PLAN = new Intl.DateTimeFormat('es', { month: 'long' });

function HealthRing({ score }: { readonly score: number }) {
  const color = healthColor(score);
  return (
    <div className="relative w-28 h-28 shrink-0">
      <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90" aria-hidden="true">
        <circle cx="60" cy="60" r={RADIUS} fill="none" stroke="var(--surface-3)" strokeWidth="11" />
        <motion.circle
          cx="60"
          cy="60"
          r={RADIUS}
          fill="none"
          stroke={color}
          strokeWidth="11"
          strokeLinecap="round"
          strokeDasharray={CIRC}
          initial={{ strokeDashoffset: CIRC }}
          animate={{ strokeDashoffset: CIRC - (score / 100) * CIRC }}
          transition={{ duration: 1.2, ease: [0.22, 0.61, 0.36, 1] }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <motion.span
          key={score}
          initial={{ scale: 0.7, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 18 }}
          className={`text-3xl font-black tabular-nums leading-none ${NUM}`}
        >
          {score}
        </motion.span>
        <span className={`text-[11px] mt-1 ${LABEL}`}>salud</span>
      </div>
    </div>
  );
}

/**
 * A partir de cuándo una foto del plan se considera devuelta del historial y
 * no recién calculada. Holgado: una carga lenta en el móvil tarda segundos, y
 * releer de más solo cuesta una petición.
 */
const FOTO_VIEJA_MS = 20_000;

export default function FinancePlanView({ initialData }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState(initialData);
  /**
   * Si el dinero del negocio cuenta para las metas.
   *
   * Arranca SIEMPRE apagado, en cada visita. El plan que la app enseña de
   * entrada es el del bolsillo del usuario; meter el negocio cambia todas las
   * cifras de la pantalla —lo libre del mes, lo que cabe en las metas, la
   * salud— y eso no puede pasar sin que él lo haya pedido.
   *
   * No es una preferencia guardada a propósito: la respuesta no es fija,
   * depende de si piensa financiar ESA meta con dinero del negocio, así que se
   * responde mirando y vuelve a su sitio al salir.
   *
   * Para quien no tenga nada marcado como negocio esto da igual: el
   * interruptor ni se monta, y `planInput` ignora su valor.
   */
  const [includeBusiness, setIncludeBusiness] = useState(false);
  const [modal, setModal] = useState<Modal>({ kind: 'none' });
  const [deleting, setDeleting] = useState<GoalProjection | null>(null);
  /**
   * Orden que el usuario está armando a mano, mientras el servidor todavía no
   * lo sabe. Es `null` cuando manda el servidor —lo normal— y solo se llena
   * entre que se suelta la tarjeta y vuelve el plan guardado, para que la lista
   * no dé un salto atrás delante de los ojos.
   */
  const [localOrder, setLocalOrder] = useState<readonly string[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  /** Referencia estable: evita que el efecto de ModalShell se reejecute en
   *  cada render (guardaba 'hidden' como overflow "anterior" del body). */
  const closeModal = useCallback(() => setModal({ kind: 'none' }), []);

  /**
   * Recarga el plan y AVISA de lo que cambió en las metas.
   *
   * Cada vez que entra información nueva —un ingreso, un aporte, una meta
   * editada, un gasto registrado— el plan se recalcula entero y la pantalla
   * cambiaba sola, sin decir qué se movió ni por qué. Ahora se comparan las dos
   * fotos y se dice la más importante en una línea: "tu viaje se adelanta 2
   * meses", "la meta ya no llega a tiempo".
   *
   * `silent` para la recarga manual del botón: ahí el usuario no ha aportado
   * ningún dato nuevo, así que no hay nada que anunciarle.
   */
  const refresh = useCallback(async (silent = false) => {
    setRefreshing(true);
    try {
      const res = await fetch('/api/finance/plan', { credentials: 'include' });
      if (!res.ok) return;
      const next = (await res.json()) as FinancePlanPayload;
      // `setData(prev => …)` y no la variable `data`: entre el clic y la
      // respuesta puede haber entrado otra actualización, y comparar contra una
      // foto vieja anunciaría un cambio que no ocurrió.
      setData((prev) => {
        if (!silent) {
          try {
            const change = topPlanChange(prev, next);
            if (change) toast.show(change.message, change.tone === 'warning' ? 'info' : 'success');
          } catch {
            // Un aviso roto jamás puede impedir que el plan se actualice.
          }
        }
        return next;
      });
    } finally {
      setRefreshing(false);
    }
  }, [toast]);

  /**
   * El servidor manda una foto nueva y la pantalla la toma.
   *
   * `data` arranca de `initialData` y después vive por su cuenta, así que lo
   * que llegaba más tarde se perdía: al volver a la app o deslizar para
   * recargar, el servidor recalculaba el plan (`router.refresh()`) y el Plan
   * seguía enseñando las metas de antes del abono hecho en Deudas. Se compara
   * la referencia, no el contenido: el primer render ya la tiene puesta.
   */
  const fotoDelServidor = useRef(initialData);
  useEffect(() => {
    if (fotoDelServidor.current === initialData) return;
    fotoDelServidor.current = initialData;
    setData(initialData);
  }, [initialData]);

  /**
   * Y si la foto con la que se monta ya es vieja, se relee sin avisar.
   *
   * Pasa al volver ATRÁS: Next devuelve la página como estaba al salir, no la
   * pide otra vez. Plan → Deudas → abonar → atrás enseñaba la meta sin el
   * abono, y nada la corregía. Una foto recién calculada tiene segundos; una
   * devuelta del historial, lo que haya durado la visita a la otra pantalla
   * (`generatedAt` lo pone el motor al calcular el plan).
   */
  const refrescarSiEsVieja = useRef(refresh);
  refrescarSiEsVieja.current = refresh;
  useEffect(() => {
    const edad = Date.now() - Date.parse(initialData.generatedAt);
    if (Number.isFinite(edad) && edad > FOTO_VIEJA_MS) {
      // Sin red la foto vieja se queda: es lo que había antes de este efecto.
      refrescarSiEsVieja.current(true).catch(() => undefined);
    }
    // Solo al montar: después manda `router.refresh()` (el efecto de arriba).
  }, []);

  /** Todas las mutaciones pasan por aquí: lanza el error del servidor tal cual. */
  const send = useCallback(async (url: string, method: string, body?: unknown) => {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new Error(payload.error ?? payload.message ?? 'Algo salió mal');
    }
    return res.json();
  }, []);

  // ── Metas ──────────────────────────────────────────────────────────────────

  /**
   * Los adornos (sonido, confeti) y el refresco van DESPUÉS de cerrar el modal
   * y sin poder tumbar el flujo: si uno fallara, el llamante mostraría "no se
   * pudo guardar" sobre una meta que sí quedó guardada.
   */
  function celebrate(run: () => void) {
    try {
      run();
    } catch {
      // un adorno roto nunca debe parecer un fallo al guardar
    }
  }

  async function saveGoal(payload: GoalPayload) {
    const editing = modal.kind === 'goal' && modal.goal !== null;
    const url = editing ? `/api/finance/goals/${(modal as { goal: FinanceGoal }).goal.id}` : '/api/finance/goals';
    await send(url, editing ? 'PATCH' : 'POST', payload);
    setModal({ kind: 'none' });
    if (!editing) {
      celebrate(() => {
        playSound('levelup');
        burstAt(window.innerWidth / 2, window.innerHeight / 3);
      });
    }
    await refresh();
  }

  /**
   * Enlazar de un toque la meta con la deuda que persigue. El PATCH reemplaza
   * la meta entera, así que viaja todo lo que ya tenía más el enlace; la
   * prioridad no va y el servidor conserva la suya.
   */
  async function linkGoal(goal: GoalProjection, debtId: string) {
    const raw = data.rawGoals.find((g) => g.id === goal.goalId);
    if (!raw) return;
    const payload: GoalPayload = {
      name: raw.name,
      emoji: raw.emoji,
      kind: raw.kind,
      targetAmount: raw.targetAmount,
      savedAmount: raw.savedAmount,
      targetDate: raw.targetDate,
      monthlyOverride: raw.monthlyOverride,
      status: raw.status,
      note: raw.note,
      debtId,
      // La meta escrita a mano conserva su fecha; sin fecha, toma la de la tarjeta.
      dateFollowsDebt: raw.targetDate === null,
    };
    try {
      await send(`/api/finance/goals/${raw.id}`, 'PATCH', payload);
      toast.show('Meta enlazada: ahora se mueve con cada abono', 'success');
      await refresh(true);
    } catch (err) {
      toast.show(err instanceof Error ? err.message : 'No se pudo enlazar la meta', 'error');
    }
  }

  /** La deuda que cada meta suelta parece perseguir (ver `sugerirDeudaParaMeta`). */
  const sugerenciaPara = (goal: GoalProjection) => {
    const raw = data.rawGoals.find((g) => g.id === goal.goalId);
    if (!raw) return null;
    const deuda = sugerirDeudaParaMeta(raw, data.credits);
    return deuda ? { id: deuda.id, name: deuda.name } : null;
  };

  async function contribute(goalId: string, amount: number, note: string | null) {
    const updated = (await send(`/api/finance/goals/${goalId}/contribute`, 'POST', { amount, note })) as FinanceGoal;
    setModal({ kind: 'none' });
    celebrate(() => {
      playSound('payment');
      if (updated.savedAmount >= updated.targetAmount) {
        confettiRain();
      } else {
        burstAt(window.innerWidth / 2, window.innerHeight / 2);
      }
    });
    await refresh();
  }

  /** Evita abrir dos veces el abono con un doble toque mientras llega Deudas. */
  const abriendoAbono = useRef(false);

  /**
   * «Aportar» a una meta suelta escribe en la meta. En una meta enganchada a
   * una deuda, en cambio, el abono va a Deudas con su propio modal: la meta lee
   * el saldo de la deuda, así que un aporte a ella se borraba en la siguiente
   * carga y la tarjeta seguía igual en Deudas.
   */
  async function abrirAporte(goal: GoalProjection) {
    if (!goal.debtId) {
      setModal({ kind: 'contribute', goal });
      return;
    }
    if (abriendoAbono.current) return;
    abriendoAbono.current = true;
    haptic(10);
    try {
      const destino = await cargarDestinoDelAbono(goal.debtId);
      if (destino.tipo === 'nada') {
        toast.show(
          destino.motivo === 'liquidada' ? 'Esa deuda ya está liquidada' : 'Esa tarjeta ya no está en Deudas',
          'info',
        );
        // Lo que enseña el Plan ya no es lo que hay en Deudas: se relee.
        await refresh(true);
        return;
      }
      setModal({ kind: 'abono', destino });
    } catch {
      toast.show('No se pudo abrir la tarjeta', 'error');
    } finally {
      abriendoAbono.current = false;
    }
  }

  async function completeGoal(goalId: string) {
    await send(`/api/finance/goals/${goalId}`, 'PATCH', { status: 'done' });
    celebrate(() => confettiRain());
    await refresh();
  }

  async function deleteGoal(goalId: string) {
    await send(`/api/finance/goals/${goalId}`, 'DELETE');
    setDeleting(null);
    await refresh();
  }

  // ── Orden de las metas ─────────────────────────────────────────────────────

  /**
   * El orden de la lista ES la prioridad, y la prioridad decide a qué meta va
   * el dinero primero (`compareGoals` en finance-engine). Arrastrar no cambia
   * de sitio una tarjeta: cambia el plan.
   */
  const persistOrder = useCallback(
    async (ids: readonly string[]) => {
      setLocalOrder(ids);
      try {
        await send('/api/finance/goals/reorder', 'PATCH', { ids });
        // Silencioso: el usuario acaba de mover la tarjeta con la mano, no hace
        // falta anunciarle que el plan cambió — lo está viendo.
        await refresh(true);
        setLocalOrder(null);
      } catch {
        // Se vuelve al orden del servidor: mejor ver la verdad que un orden
        // inventado que se deshará solo en la próxima recarga.
        setLocalOrder(null);
        toast.show('No se pudo guardar el orden', 'error');
      }
    },
    [send, refresh, toast],
  );

  /** Lo que se está arrastrando ahora mismo, para guardarlo al soltar. */
  const draggingOrder = useRef<readonly string[] | null>(null);

  const previewOrder = useCallback((ids: string[]) => {
    draggingOrder.current = ids;
    setLocalOrder(ids);
  }, []);

  const commitOrder = useCallback(() => {
    const next = draggingOrder.current;
    draggingOrder.current = null;
    // Sin `next` el asa se agarró pero la tarjeta no llegó a moverse: no hay
    // orden nuevo que guardar.
    if (!next) return;
    haptic(10);
    void persistOrder(next);
  }, [persistOrder]);

  // ── Ingresos ───────────────────────────────────────────────────────────────

  async function createIncome(payload: IncomePayload) {
    await send('/api/finance/income', 'POST', payload);
    const esCheque = payload.frequency === 'one_time' && (payload.receivedOn ?? '') <= todayKey();
    if (esCheque && landsInMonth(payload.receivedOn, new Date())) {
      // Con el negocio fuera del plan, de un cheque mixto se reparte solo la
      // parte personal: es la que cuenta en las cifras de al lado.
      const parte = includeBusiness ? 1 : 1 - payload.businessShare / 100;
      chequesNuevos.current += payload.amount * parte;
    }
    await refresh();
  }

  /**
   * Los cheques apuntados en esta visita al modal, todavía sin repartir.
   *
   * El reparto se abre al CERRARLO y no al guardar: se pueden apuntar varios
   * cheques seguidos, y abrir otra hoja a media faena cortaba la cuenta.
   */
  const chequesNuevos = useRef(0);
  const cerrarIngresos = useCallback(() => {
    const monto = Math.round(chequesNuevos.current * 100) / 100;
    chequesNuevos.current = 0;
    setModal(monto > 0 ? { kind: 'reparto', monto } : { kind: 'none' });
  }, []);

  async function toggleIncome(id: string, isActive: boolean) {
    await send(`/api/finance/income/${id}`, 'PATCH', { isActive });
    await refresh();
  }

  async function deleteIncome(id: string) {
    await send(`/api/finance/income/${id}`, 'DELETE');
    await refresh();
  }

  async function updateIncomeAmount(id: string, amount: number) {
    await send(`/api/finance/income/${id}`, 'PATCH', { amount });
    await refresh();
  }

  // ── Acciones de los consejos ───────────────────────────────────────────────

  /**
   * ¿Se está mirando SOLO el dinero personal?
   *
   * Es distinto de «el interruptor está apagado»: quien no tiene nada marcado
   * como negocio no ve interruptor, y para él no hay nada que filtrar.
   */
  const personalOnly = !includeBusiness && data.scopes.hasBusiness;

  function runAdviceAction(action: AdviceAction) {
    haptic(10);
    switch (action.kind) {
      case 'add_income':
        return setModal({ kind: 'income' });
      case 'add_goal':
        return setModal({ kind: 'goal', goal: null });
      case 'open_payments':
        // El consejo dice «tus pagos fijos se llevan $1.840» —solo tu parte— y
        // el enlace abría esta pantalla en «Todo», con el negocio dentro. Se
        // lleva el ámbito puesto para que el consejo y su destino hablen del
        // mismo dinero.
        return router.push(personalOnly ? '/payments?scope=personal' : '/payments');
      case 'open_budget':
        return router.push(personalOnly ? '/budget?scope=personal' : '/budget');
      case 'open_trips':
        return router.push(personalOnly ? '/shopping-trips?scope=personal' : '/shopping-trips');
      case 'open_debts':
        return router.push(personalOnly ? '/debts?scope=personal' : '/debts');
      case 'edit_goal': {
        const goal = data.rawGoals.find((g) => g.id === action.goalId);
        return setModal({ kind: 'goal', goal: goal ?? null });
      }
      case 'contribute': {
        // `view` y no `data`: el consejo que se acaba de tocar se generó con la
        // vista actual, así que el modal tiene que abrirse con esa misma
        // proyección. Con `data` mostraría los números del plan completo aunque
        // el usuario tenga el negocio excluido.
        const projection = view.goals.find((g) => g.goalId === action.goalId);
        if (projection) void abrirAporte(projection);
        return;
      }
      default:
        return undefined;
    }
  }

  // ── Derivados ──────────────────────────────────────────────────────────────

  /** La foto completa del mes, tal cual la trajo el servidor. */
  const fullInput: PlanInput = useMemo(
    () => ({
      incomes: data.incomes,
      goals: data.rawGoals,
      fixedPayments: data.payments,
      // Las cuotas de crédito faltaban aquí: el simulador calculaba con más
      // dinero libre del que hay y prometía metas antes de tiempo.
      credits: data.credits,
      settledCredits: data.settledCredits,
      groceriesMonthly: data.groceries.baseline,
      groceriesSource: data.groceries.baselineSource,
      groceriesSpentThisMonth: data.groceries.spentThisMonth,
      groceries: data.groceries,
      // Faltaba lo mismo que faltaba en las cuotas de crédito: sin esto el
      // simulador y la vista solo-personal calculan con dinero ya gastado en
      // comer fuera y prometen metas antes de tiempo.
      otherExpensesMonthly: data.otherSpend.baseline,
      otherSpend: data.otherSpend,
      // Los porcentajes de negocio: sin ellos, apagar «contar el negocio»
      // dejaba el super y los gastos de fuera enteros del lado personal.
      groceriesBusinessShare: data.groceriesBusinessShare,
      otherBusinessShare: data.otherBusinessShare,
    }),
    [data],
  );

  /**
   * Lo que se está mirando. Con el negocio excluido el plan se RECALCULA con el
   * MISMO motor puro que usa el servidor, así que las dos vistas son igual de
   * fiables: no hay una versión «de verdad» y otra aproximada.
   */
  const planInput = useMemo(
    () => (includeBusiness || !data.scopes.hasBusiness ? fullInput : personalOnlyInput(fullInput)),
    [fullInput, includeBusiness, data.scopes.hasBusiness],
  );

  const view = useMemo(
    () => (planInput === fullInput ? data : { ...data, ...buildFinancePlan(planInput) }),
    [data, planInput, fullInput],
  );

  /**
   * Las metas activas en el orden que manda: el del servidor, salvo mientras
   * el usuario acaba de mover una y todavía no ha vuelto el plan guardado.
   */
  const activeGoals = useMemo(() => {
    const active = view.goals.filter((g) => g.status === 'active');
    return localOrder ? applyOrder(active, localOrder, (g) => g.goalId) : active;
  }, [view.goals, localOrder]);

  /** Las flechas del teclado hacen lo mismo que el dedo, sin arrastrar. */
  const moveGoal = useCallback(
    (id: string, delta: number) => {
      const current = activeGoals.map((g) => g.goalId);
      const next = moveInOrder(current, id, delta);
      if (next === current) return;
      haptic(8);
      void persistOrder(next);
    },
    [activeGoals, persistOrder],
  );

  /**
   * Mínimos de crédito del negocio que este plan NO está contando.
   *
   * `data` es siempre el plan COMPLETO tal como lo calculó el servidor y
   * `view` es lo que se está mirando, así que su diferencia es exactamente lo
   * que se dejó fuera al apagar «contar el negocio». Con el negocio incluido
   * las dos son la misma cifra y esto da cero.
   *
   * De los MÍNIMOS y no de las cuotas: es la cifra de la fila de «Tu mes» que
   * acompaña, y con las cuotas el aviso hablaba de otro número.
   */
  const creditsBusinessExcluded = Math.max(
    0,
    Math.round((data.cashFlow.creditMinimums - view.cashFlow.creditMinimums) * 100) / 100,
  );

  /**
   * Lo mismo con lo GASTADO en super y fuera del super. Las tarjetas de comida
   * y de fuera del super, debajo, enseñan el gasto entero (`data`); «Tu mes»
   * enseña lo de este plan (`view`). Con el negocio apagado, lo que separa sus
   * dos «llevas» es esto, y la fila lo dice.
   */
  const groceriesBusinessExcluded = Math.max(
    0,
    Math.round((data.cashFlow.groceriesSpent - view.cashFlow.groceriesSpent) * 100) / 100,
  );
  const otherBusinessExcluded = Math.max(
    0,
    Math.round((data.cashFlow.otherSpent - view.cashFlow.otherSpent) * 100) / 100,
  );

  /**
   * El desglose de la nota, calculado sobre `view` y no sobre `data`: con el
   * negocio apagado el anillo ya enseña otra nota, y la explicación tiene que
   * hablar de ESAS cifras o diría una cosa distinta de la que se ve.
   */
  const health = useMemo(
    () => explainHealthScore(view.cashFlow, view.goals, view.debts),
    [view],
  );

  const doneGoals = view.goals.filter((g) => g.status === 'done');
  const cash = view.cashFlow;
  /** Sin ingreso no hay plan que calcular: la cabecera cambia de prioridad. */
  const needsIncome = cash.monthlyIncome <= 0;

  return (
    <div className="space-y-5 pb-24">
      {/* ─── Hero: salud financiera ──────────────────────────────────────── */}
      <section className="relative overflow-hidden rounded-3xl bg-linear-to-br from-sky-100 via-blue-100 to-sky-50 border border-sky-200 p-5 shadow-sm">
        <div className="absolute -top-10 -right-8 w-40 h-40 rounded-full bg-[var(--surface-2)] blur-2xl" aria-hidden="true" />
        {/* Toda la cabecera es un solo botón.
            El anillo era el elemento más llamativo de la pantalla y el único
            que no se podía interrogar: «71 · Saludable» sin decir qué mide ni
            de qué periodo habla. El blanco es el bloque entero —anillo, nota y
            las dos cifras— porque todas responden a la misma pregunta y un
            objetivo grande es lo que espera un dedo. El icono y el chevrón
            hacen de invitación; no hace falta un «toca aquí» escrito. */}
        <button
          type="button"
          onClick={() => { haptic(10); setModal({ kind: 'health' }); }}
          aria-label={`Salud financiera: ${view.healthScore} de 100, ${healthLabel(view.healthScore)}. Ver cómo se calcula`}
          className="relative flex w-full items-center gap-5 rounded-3xl text-left transition active:scale-[0.99] hover:bg-white/40"
        >
          <HealthRing score={view.healthScore} />
          <div className="min-w-0 flex-1">
            <p className={`flex items-center gap-1 text-[11px] font-bold ${LABEL}`}>
              Salud financiera
              <InformationCircleIcon className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            </p>
            <p className={`flex items-center gap-1 text-2xl font-black leading-tight ${NUM}`}>
              {healthLabel(view.healthScore)}
              <ChevronRightIcon className="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div>
                <p className={`text-[11px] font-bold first-letter:uppercase ${LABEL}`}>
                  Ingresos de {MES_DEL_PLAN.format(new Date())}
                </p>
                <p className={`font-black tabular-nums ${NUM}`}>{fmtMoney(cash.monthlyIncome)}</p>
                {/* Las mismas dos mitades y las mismas palabras que el modal de
                    ingresos: lo cobrado suelto y lo que se repite. */}
                {cash.oneTimeIncome > 0 && cash.recurringIncome > 0 && (
                  <p className={`text-[11px] ${LABEL}`}>
                    {fmtMoney(cash.oneTimeIncome)} cobrados + {fmtMoney(cash.recurringIncome)} regulares
                  </p>
                )}
              </div>
              {/* Tras lo que PIDE el mes, no tras el plan de las tarjetas: lo
                  que se abona de más para liquidar un 0 % es una decisión, y
                  restado aquí parecía un mes que no cierra. «Tu mes» lo enseña
                  aparte. */}
              <div>
                <p className={`text-[11px] font-bold ${LABEL}`}>{palabraDelResto(cash)}</p>
                <p className={`font-black tabular-nums ${NUM}`}>{fmtMoney(Math.abs(cash.afterObligations))}</p>
              </div>
            </div>
          </div>
        </button>

        {/* Sin ingresos cargados, «Ingresos» es LA acción: se lleva el ancho y el
            color, y «Nueva meta» pasa a segundo plano. Es el mismo mensaje que
            antes repetía el consejero más abajo, pero dicho con la jerarquía en
            vez de con un párrafo de instrucciones. */}
        <div className="relative flex gap-2 mt-4">
          <button
            type="button"
            onClick={() => { haptic(12); setModal({ kind: 'goal', goal: null }); }}
            className={`flex items-center justify-center gap-1.5 py-2.5 rounded-2xl text-sm shadow-sm transition ${
              needsIncome ? `px-4 font-bold ${BTN_SOFT}` : `flex-1 font-black ${BTN_PRIMARY}`
            }`}
          >
            <PlusIcon className="w-4 h-4" />
            Nueva meta
          </button>
          <button
            type="button"
            onClick={() => { haptic(10); setModal({ kind: 'income' }); }}
            className={`flex items-center justify-center gap-1.5 py-2.5 rounded-2xl text-sm transition ${
              needsIncome ? `flex-1 font-black shadow-sm ${BTN_PRIMARY}` : `px-4 font-bold ${BTN_SOFT}`
            }`}
          >
            <BriefcaseIcon className="w-4 h-4" />
            Ingresos
          </button>
          <button
            type="button"
            onClick={() => { haptic(8); void refresh(true); }}
            aria-label="Actualizar plan"
            className={`p-2.5 rounded-2xl transition ${BTN_SOFT}`}
          >
            <ArrowPathIcon className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* ¿El dinero del negocio cuenta para las metas?
            Solo aparece si hay negocio. La respuesta no es fija —depende de si
            el usuario piensa financiar ESA meta con dinero del negocio— así que
            es un interruptor a la vista y no un ajuste enterrado. */}
        {data.scopes.hasBusiness && (
          <button
            type="button"
            onClick={() => { haptic(10); setIncludeBusiness((v) => !v); }}
            aria-pressed={includeBusiness}
            className="relative mt-2 flex w-full items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3.5 py-2.5 text-left transition active:scale-[0.99] hover:bg-white"
          >
            <span
              style={includeBusiness ? { backgroundImage: 'var(--aurora)' } : undefined}
              className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                includeBusiness ? 'shadow-[var(--glow)]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  includeBusiness ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-black text-black">
                Contar el negocio en el plan
              </span>
              <span className={`block text-[11px] ${LABEL}`}>
                {includeBusiness
                  ? `Incluye ${fmtMoney(data.scopes.business.income)} que factura y ${fmtMoney(data.scopes.business.expenses)} que gasta`
                  : 'Solo tu dinero personal cuenta para las metas'}
              </span>
            </span>
          </button>
        )}
      </section>

      {/* ─── Flujo del mes ───────────────────────────────────────────────── */}
      <CashFlowCard
        cash={cash}
        creditsBusinessExcluded={creditsBusinessExcluded}
        groceriesBusinessExcluded={groceriesBusinessExcluded}
        otherBusinessExcluded={otherBusinessExcluded}
        onRepartir={
          data.incomes.some((i) => i.frequency === 'one_time')
            ? () => { haptic(10); setModal({ kind: 'reparto', monto: 0 }); }
            : undefined
        }
        onOpenIncome={() => setModal({ kind: 'income' })}
        onOpenPayments={() => router.push(personalOnly ? '/payments?scope=personal' : '/payments')}
        onOpenBudget={() => router.push(personalOnly ? '/budget?scope=personal' : '/budget')}
        onOpenDebts={() => router.push(personalOnly ? '/debts?scope=personal' : '/debts')}
        onOpenTrips={() => router.push(personalOnly ? '/shopping-trips?scope=personal' : '/shopping-trips')}
      />

      {/* ─── Ahorro: de un mes al siguiente ──────────────────────────────── */}
      {/* El mismo ámbito que el resto del Plan: con el negocio fuera, fuera
          también de lo que entró y salió. */}
      {data.ahorro && (
        <AhorroCard
          ahorro={personalOnly ? data.ahorro.personal : data.ahorro.completo}
          soloPersonal={personalOnly}
          onCambio={() => void refresh(true)}
          onAbrirIngresos={() => setModal({ kind: 'income' })}
        />
      )}

      {/* ─── Compras reales ──────────────────────────────────────────────── */}
      <GrocerySpendCard
        groceries={data.groceries}
        history={data.history}
      />

      {/* ─── Lo que se va fuera del super ────────────────────────────────── */}
      <OtherSpendCard other={data.otherSpend} onChanged={() => void refresh(true)} />

      {/* ─── Consejero ───────────────────────────────────────────────────── */}
      <AdviceFeed advice={view.advice} onAction={runAdviceAction} />

      {/* ─── Negocio ─────────────────────────────────────────────────────── */}
      {/* `planInput` y no `data`: con el negocio excluido, la vista se
          recalcula con el motor puro, y el desglose tiene que contar la misma
          historia que las cifras que acompaña. */}
      <BusinessPanel
        scopes={view.scopes}
        items={{
          incomes: planInput.incomes,
          fixedPayments: planInput.fixedPayments,
          credits: planInput.credits ?? [],
          settledCredits: planInput.settledCredits,
          groceriesMonthly: planInput.groceriesMonthly,
          groceriesBusinessShare: planInput.groceriesBusinessShare ?? 0,
          otherExpensesMonthly: planInput.otherExpensesMonthly ?? 0,
          otherBusinessShare: planInput.otherBusinessShare ?? 0,
        }}
      />

      {/* ─── Deuda ───────────────────────────────────────────────────────── */}
      <DebtPanel debts={view.debts} />

      {/* ─── Metas ───────────────────────────────────────────────────────── */}
      {/* `id`: «Ver mis Metas» en Deudas aterriza aquí, no arriba del Plan. */}
      <section id="metas" className="scroll-mt-24 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-black text-black">
            Tus metas
          </h2>
          {activeGoals.length > 0 && (
            <span className="text-[11px] text-slate-400">
              {activeGoals.length} {activeGoals.length === 1 ? 'activa' : 'activas'}
            </span>
          )}
        </div>

        {activeGoals.length === 0 ? (
          /* Sin instrucciones: el tipo de meta se elige tocándolo, y el
             formulario abre con esa opción ya puesta. */
          <div className="grid grid-cols-3 gap-3">
            {GOAL_SHORTCUTS.map(({ id, kind, emoji, label }) => (
              <motion.button
                key={id}
                type="button"
                whileTap={{ scale: 0.94 }}
                transition={{ type: 'spring', stiffness: 500, damping: 25 }}
                onClick={() => { haptic(12); setModal({ kind: 'goal', goal: null, preset: kind }); }}
                className="flex flex-col items-center justify-center gap-2 aspect-square rounded-3xl bg-[var(--surface-2)] border border-sky-100 shadow-sm active:shadow-inner transition-shadow"
              >
                <span className="text-3xl leading-none" aria-hidden="true"><Icono e={emoji} className="h-8 w-8" /></span>
                <span className={`text-xs font-bold ${NUM}`}>{label}</span>
              </motion.button>
            ))}
          </div>
        ) : (
          /* Arrastrando el asa de cada tarjeta se decide qué meta va primero.
             No es orden visual: la posición se guarda como `priority`, y el
             motor reparte el dinero en ese orden. */
          <GoalReorderList
            goals={activeGoals}
            onReorder={previewOrder}
            onCommit={commitOrder}
            onMove={moveGoal}
            onContribute={(goal) => void abrirAporte(goal)}
            onEdit={(goal) => {
              const raw = data.rawGoals.find((g) => g.id === goal.goalId) ?? null;
              setModal({ kind: 'goal', goal: raw });
            }}
            onDelete={(goal) => setDeleting(goal)}
            onComplete={(goal) => void completeGoal(goal.goalId)}
            puedeEnlazar={data.credits.some((c) => c.balance > 0)}
            sugerenciaPara={sugerenciaPara}
            onLink={(goal, debtId) => void linkGoal(goal, debtId)}
          />
        )}

        {doneGoals.length > 0 && (
          <details className="rounded-2xl border border-sky-200 bg-sky-50/60 px-4 py-3">
            <summary className={`cursor-pointer text-sm font-bold select-none ${NUM}`}>
              Metas logradas ({doneGoals.length})
            </summary>
            <ul className="mt-3 space-y-2">
              {doneGoals.map((g) => (
                <li key={g.goalId} className="flex items-center justify-between text-sm">
                  <span className="text-slate-700 truncate">
                    <Icono e={g.emoji} className="h-4 w-4" />{' '}{g.name}
                  </span>
                  <span className={`font-bold tabular-nums shrink-0 ml-3 ${NUM}`}>
                    {fmtMoney(g.targetAmount)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {/* ─── Modales ─────────────────────────────────────────────────────────
          Renderizado condicional directo, SIN AnimatePresence.

          Con AnimatePresence los tres hijos condicionales se volvían `false` a
          la vez al cerrar, y nunca completaba el desmontaje: el modal quedaba
          montado e invisible (opacity 0), con el fondo bloqueado y el overlay
          capturando los clics. La app parecía congelada justo después de
          guardar una meta — y ni «Cancelar» la liberaba.

          La animación de ENTRADA se conserva (ocurre al montar). Perder la de
          salida es un precio ínfimo por un cierre que siempre funciona. */}
      {modal.kind === 'goal' && (
        <GoalFormModal
          goal={modal.goal}
          preset={modal.preset}
          monthlyAvailable={cash.goalsBudget}
          // Solo las que aun se deben: enganchar una meta a una tarjeta ya
          // liquidada la daria por cumplida en el mismo instante.
          // Agrupadas por tarjeta, como en Deudas: con «Compras 2741»,
          // «Unlimited Cash 2741» y «Saldo nuevo 2741» sueltos no se veía que
          // eran la misma tarjeta, ni cuál era el 0 % que la meta persigue.
          debts={agruparPorTarjeta(data.credits.filter((c) => c.balance > 0)).flatMap((fila) => {
            const tramos = fila.tipo === 'tarjeta' ? fila.tramos : [fila.credito];
            const tarjeta = fila.tipo === 'tarjeta' ? cardTitle(tramos) : null;
            return tramos.map((c) => ({
              id: c.id,
              name: c.name,
              balance: c.balance,
              tarjeta,
              promoEndsOn: c.promoEndsOn,
              fechaPropuesta: fechaQueProponeLaDeuda(c, todayKey()).fecha,
            }));
          })}
          onSave={saveGoal}
          onClose={closeModal}
        />
      )}
      {modal.kind === 'income' && (
        <IncomeModal
          incomes={data.incomes}
          onCreate={createIncome}
          onToggle={toggleIncome}
          onDelete={deleteIncome}
          onUpdateAmount={updateIncomeAmount}
          onClose={cerrarIngresos}
        />
      )}
      {modal.kind === 'reparto' && (
        <RepartoSheet montoInicial={modal.monto} input={planInput} onClose={closeModal} />
      )}
      {modal.kind === 'health' && (
        <HealthDetailSheet
          breakdown={health}
          cash={cash}
          businessIncluded={data.scopes.hasBusiness ? includeBusiness : null}
          onClose={closeModal}
        />
      )}
      {modal.kind === 'contribute' && (
        <ContributeModal
          goal={modal.goal}
          onContribute={(amount, note) => contribute(modal.goal.goalId, amount, note)}
          onClose={closeModal}
        />
      )}
      {modal.kind === 'abono' && (
        <AbonoDeMeta
          destino={modal.destino}
          onClose={closeModal}
          // El modal de Deudas se cierra solo y trae su propio festejo; aquí
          // queda releer el Plan, que es lo que mueve la meta.
          onPaid={() => {
            toast.show('Abonado en Deudas', 'success');
            void refresh(true);
          }}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        title={`¿Eliminar «${deleting?.name ?? ''}»?`}
        message="Se borrará la meta y su historial de aportes. Esta acción no se puede deshacer."
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => { if (deleting) void deleteGoal(deleting.goalId); }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
