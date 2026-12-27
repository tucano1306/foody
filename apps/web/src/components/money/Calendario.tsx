import { fmtMoneyFine } from '@/components/finance/finance-ui';
import { fechaCorta } from '@/components/finance/ahorro-ui';
import { diasEntre, sumarDias, type Vencimiento } from '@/lib/dinero';

/**
 * Las próximas semanas, con los días en que se paga marcados. La lista de
 * debajo dice qué es cada uno; esto enseña cuándo se juntan.
 */
export default function Calendario({ hoy, vencimientos }: { readonly hoy: string; readonly vencimientos: readonly Vencimiento[] }) {
  const lunes = sumarDias(hoy, -((new Date(`${hoy}T12:00:00Z`).getUTCDay() + 6) % 7));
  const semanas = Math.ceil((diasEntre(lunes, hoy) + 31) / 7);
  const por = new Map<string, number>();
  for (const v of vencimientos) por.set(v.dia, (por.get(v.dia) ?? 0) + v.monto);
  return (
    <div className="mb-3 grid grid-cols-7 gap-1 text-center">
      {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d) => <span key={d} aria-hidden="true" className="text-[11px] font-bold text-slate-500">{d}</span>)}
      {Array.from({ length: semanas * 7 }, (_, i) => sumarDias(lunes, i)).map((dia) => {
        const monto = por.get(dia);
        const color = monto ? 'bg-[#1b3a63] font-black text-white' : dia < hoy ? 'text-slate-400' : 'text-slate-700';
        return (
          <span key={dia} className={`grid h-9 place-items-center rounded-full text-xs tabular-nums ${color} ${dia === hoy ? 'ring-2 ring-[var(--accent)]' : ''}`} title={monto ? fmtMoneyFine(monto) : undefined}>
            <span aria-hidden="true">{Number(dia.slice(8))}</span>
            {monto && <span className="sr-only">{fechaCorta(dia, hoy)}: {fmtMoneyFine(monto)}</span>}
          </span>
        );
      })}
    </div>
  );
}
