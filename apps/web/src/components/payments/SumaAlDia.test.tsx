import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import type { ScopeFilter } from '@/lib/expense-scope';
import SumaAlDia from './SumaAlDia';

/**
 * «Ver en la misma sección algo que me diga la suma de todos los totales de
 * todos los pagos (…), que me dé a escoger si quiero ver los datos personales
 * y los del negocio por separado.»
 *
 * Importes inventados: este repo es público. Las cifras salen a mano, en
 * centavos ÷ 31 días, al centavo más cercano.
 */
const DICIEMBRE = new Date('2026-12-15T17:00:00Z');
const formato = (n: number) => `$${n.toFixed(2)}`;
const iconoDe = () => '💰';

function pago(over: Partial<MonthlyPayment>): MonthlyPayment {
  return {
    id: 'p',
    name: 'Pago',
    amount: 100,
    dueDay: 3,
    category: 'other',
    currency: 'USD',
    isActive: true,
    isPaidThisMonth: false,
    businessShare: 0,
    daysUntilDue: 5,
    ...over,
  } as MonthlyPayment;
}

const PAGOS = [
  pago({ id: 'a', name: 'Hipoteca', amount: 1240 }), // 40.00
  pago({ id: 'b', name: 'Mantenimiento', amount: 612.3 }), // 19.75
  pago({ id: 'c', name: 'Local', amount: 930, businessShare: 100 }), // 30.00
  pago({ id: 'd', name: 'Celular', amount: 134.38, businessShare: 60 }), // 4.33: 2.60 negocio + 1.73 personal
  pago({ id: 'e', name: 'Seguro del carro', amount: 480, frequency: 'semiannual', anchorMonth: 4 }), // 80 al mes: 2.58
  pago({ id: 'f', name: 'Luz', amount: 0, isVariableAmount: true }), // sin estimar: no suma
];

/** Con el ámbito en un estado, como lo tiene la pantalla de Pagos. */
function Montaje({ pagos = PAGOS, inicial = 'all' }: { readonly pagos?: MonthlyPayment[]; readonly inicial?: ScopeFilter }) {
  const [ambito, setAmbito] = useState<ScopeFilter>(inicial);
  return (
    <SumaAlDia
      pagos={pagos}
      ambito={ambito}
      onAmbito={setAmbito}
      mes="diciembre"
      ahora={DICIEMBRE}
      formato={formato}
      iconoDe={iconoDe}
    />
  );
}

const fila = () => screen.getByRole('button', { name: /^Al día/ });

function abrir() {
  fireEvent.click(fila());
  return screen.getByRole('dialog', { name: 'Al día' });
}

/** Cada fila de la hoja: nombre, su cuenta y su cifra. */
function filas(hoja: HTMLElement): string[][] {
  return within(hoja)
    .getAllByRole('listitem')
    .map((li) => Array.from(li.querySelectorAll('span.block, span.t-num')).map((s) => s.textContent ?? ''));
}

describe('SumaAlDia', () => {
  it('fuera, el total de todos los pagos y entre cuántos días se dividió', () => {
    render(<Montaje />);
    expect(fila()).toHaveTextContent('÷ 31 días de diciembre');
    expect(fila()).toHaveTextContent('$96.66'); // 40 + 30 + 19.75 + 4.33 + 2.58
  });

  it('dentro, la división de cada pago, la más cara primero, y el total debajo', () => {
    render(<Montaje />);
    const hoja = abrir();
    expect(filas(hoja)).toEqual([
      ['Hipoteca', '$1240.00 ÷ 31', '$40.00'],
      ['Local', '$930.00 ÷ 31', '$30.00'],
      ['Mantenimiento', '$612.30 ÷ 31', '$19.75'],
      ['Celular', '$134.38 ÷ 31', '$4.33'],
      ['Seguro del carro', '$80.00 al mes ÷ 31', '$2.58'],
    ]);
    expect(within(hoja).getByText('Total al día').nextElementSibling).toHaveTextContent('$96.66');
  });

  it('las pestañas dan los tres totales, y «Negocio» deja solo lo del negocio', () => {
    render(<Montaje />);
    const hoja = abrir();
    expect(within(hoja).getByRole('button', { name: /Todo/ })).toHaveTextContent('$96.66');
    expect(within(hoja).getByRole('button', { name: /Personal/ })).toHaveTextContent('$64.06');

    fireEvent.click(within(hoja).getByRole('button', { name: /Negocio/ }));
    expect(filas(hoja)).toEqual([
      ['Local', '$930.00 ÷ 31', '$30.00'],
      ['Celular', '$134.38 ÷ 31 · 60 % negocio', '$2.60'],
    ]);
    expect(within(hoja).getByText('Total al día').nextElementSibling).toHaveTextContent('$32.60');
    // La pantalla comparte la vista: la fila de fuera dice lo mismo.
    expect(fila()).toHaveTextContent('$32.60');
  });

  it('«Personal» deja lo personal, con la parte suya de lo mixto', () => {
    render(<Montaje inicial="personal" />);
    expect(fila()).toHaveTextContent('$64.06');
    const hoja = abrir();
    expect(filas(hoja)).toEqual([
      ['Hipoteca', '$1240.00 ÷ 31', '$40.00'],
      ['Mantenimiento', '$612.30 ÷ 31', '$19.75'],
      ['Seguro del carro', '$80.00 al mes ÷ 31', '$2.58'],
      ['Celular', '$134.38 ÷ 31 · 40 % personal', '$1.73'],
    ]);
    expect(within(hoja).getByText('Total al día').nextElementSibling).toHaveTextContent('$64.06');
  });

  it('sin nada del negocio no hay pestañas que escoger', () => {
    render(<Montaje pagos={[PAGOS[0], PAGOS[1]]} />);
    const hoja = abrir();
    expect(within(hoja).queryByRole('button', { name: /Negocio/ })).not.toBeInTheDocument();
    expect(within(hoja).getByText('Total al día').nextElementSibling).toHaveTextContent('$59.75');
  });

  it('un importe estimado lleva su ≈, y el total también', () => {
    render(<Montaje pagos={[PAGOS[0], pago({ id: 'g', name: 'Agua', amount: 93, isVariableAmount: true })]} />);
    expect(fila()).toHaveTextContent('≈$43.00'); // 40 + 3
    const hoja = abrir();
    expect(filas(hoja)[1]).toEqual(['Agua', '$93.00 ÷ 31', '≈$3.00']);
  });

  it('sin ningún importe que dividir no se pinta', () => {
    const { container } = render(<Montaje pagos={[PAGOS[5]]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
