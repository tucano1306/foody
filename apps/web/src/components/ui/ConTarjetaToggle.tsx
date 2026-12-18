'use client';

interface Props {
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly disabled?: boolean;
}

/**
 * «💳 Con tarjeta de crédito»: el interruptor de cada ticket.
 *
 * El ahorro cuenta el dinero que sale de la cuenta, y un ticket pagado con
 * tarjeta no sale el día de la compra: sale al abonar la tarjeta. Sin esta
 * marca se restaba dos veces, en el ticket y en el abono. Empieza apagado:
 * el dueño paga «de las dos formas», y lo de siempre era pagar de la cuenta.
 *
 * El mismo dibujo que el interruptor del negocio en el Plan, para que se
 * reconozca como interruptor sin explicarlo.
 */
export default function ConTarjetaToggle({ value, onChange, disabled = false }: Props) {
  return (
    <button
      type="button"
      aria-pressed={value}
      disabled={disabled}
      onClick={() => onChange(!value)}
      className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left transition active:scale-[0.99] disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800"
    >
      <span className="min-w-0 flex-1 text-sm font-semibold text-slate-700 dark:text-slate-200">
        💳 Con tarjeta de crédito
      </span>
      <span
        aria-hidden="true"
        style={value ? { backgroundImage: 'var(--aurora)' } : undefined}
        className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
          value ? 'shadow-[var(--glow)]' : 'bg-slate-300 dark:bg-slate-600'
        }`}
      >
        <span
          className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${
            value ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}
