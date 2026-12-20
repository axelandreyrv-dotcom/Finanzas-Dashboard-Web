import { useState } from "react";
import { applyPayment, debtBalance, debtProgress, periodFactor, previewPayment, removePayment, toDisplay, totalPayments } from "../shared/calc";
import { uid } from "../shared/defaults";
import { money } from "../shared/format";
import { MAX_PAYMENTS, MAX_TOTAL_PAYMENTS, fitsBodyLimit, isValidIsoDate, type Budget, type Debt } from "../shared/schema";
import { AmountField, DeleteButton } from "../ui/primitives";
import { useBudget, useStore } from "../store";

const inputBase =
  "h-12 w-full rounded-xl border-[1.5px] border-border bg-muted px-3.5 text-[15px] text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus-visible:border-[var(--fy-600)] focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--fy-600)_20%,transparent)]";

const secondaryBtn =
  "fy-focus inline-flex min-h-11 items-center justify-center rounded-full border-[1.5px] border-border px-5 text-sm font-medium transition-colors hover:bg-[var(--fy-soft)]";

/** Fecha de hoy en hora local como AAAA-MM-DD. */
function today() {
  const n = new Date();
  const p = (v: number) => String(v).padStart(2, "0");
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

const dateFmt = new Intl.DateTimeFormat("es-CR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fmtDate = (d: string) => (isValidIsoDate(d) ? dateFmt.format(new Date(`${d}T00:00:00Z`)) : d);

export function DebtPayments({ debt: d }: { debt: Debt }) {
  const b = useBudget();
  const { update, view } = useStore();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(0);
  const [date, setDate] = useState(today);

  const show = (crc: number) => money(toDisplay(crc, "monthly", view.currency, b.exchangeRate), view.currency);
  const progress = debtProgress(d, b.exchangeRate);
  const payments = d.payments ?? [];
  const max = today();
  const validDate = isValidIsoDate(date) && date <= max;
  const bal = debtBalance(d, b.exchangeRate);
  const pv = previewPayment(d, amount, validDate ? date : max, b.exchangeRate);
  const full = totalPayments(b) >= MAX_TOTAL_PAYMENTS;
  const canSave = amount > 0 && bal > 0 && validDate && pv.amount > 0 && !full;
  const formOpen = open && bal > 0;

  const patchDebt = (fn: (i: Debt) => Debt) =>
    update((x) => ({ ...x, debts: x.debts.map((i) => (i.id === d.id ? fn(i) : i)) }));

  const openForm = () => {
    // la cuota en el periodo que se está viendo (quincenal = mitad)
    setAmount(Math.round(d.payment * periodFactor(view.period) * 100) / 100);
    setDate(today());
    setOpen(true);
  };

  const [tooBig, setTooBig] = useState(false);

  const save = () => {
    if (!canSave) return;
    const id = uid();
    const withPayment = (x: Budget) => ({ ...x, debts: x.debts.map((i) => (i.id === d.id ? applyPayment(i, amount, date, id, b.exchangeRate) : i)) });
    if (!fitsBodyLimit(withPayment(b))) {
      setTooBig(true);
      return;
    }
    update(withPayment);
    setTooBig(false);
    setOpen(false);
  };

  const pctDone = progress.ratio === null ? 0 : Math.round(progress.ratio * 100);

  return (
    <div className="mt-3 space-y-3">
      {progress.ratio !== null && (
        <div>
          <p className="text-sm">
            Pagado <strong>{pctDone}%</strong> de {show(d.original ?? 0)}
          </p>
          <div
            role="progressbar"
            aria-label="Avance del pago de la deuda"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pctDone}
            className="mt-1.5 h-2 overflow-hidden rounded-full bg-border"
          >
            <div className="h-full rounded-full bg-[var(--fy-700)]" style={{ width: `${pctDone}%` }} />
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Has pagado {show(progress.paid)}, de los cuales {show(progress.interest)} fueron intereses.
          </p>
        </div>
      )}

      {bal <= 0 ? (
        (d.original ?? 0) > 0 ? <p className="text-sm font-medium text-[var(--good)]">¡Deuda saldada!</p> : null
      ) : !formOpen ? (
        <button type="button" className={secondaryBtn} onClick={openForm}>
          Registrar pago
        </button>
      ) : (
        <div className="space-y-3 rounded-[14px] border border-border p-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-muted-foreground">
              Monto del pago
              <AmountField className="mt-1" label="Monto del pago" periodic={false} value={amount} onChange={setAmount} />
            </label>
            <label className="block text-xs font-medium text-muted-foreground">
              Fecha del pago
              <input
                type="date"
                aria-label="Fecha del pago"
                className={`${inputBase} mt-1`}
                value={date}
                max={max}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          </div>

          <div className="space-y-1.5 text-sm">
            <p>
              <span className="num">{show(pv.interest)}</span> a intereses · <span className="num">{show(Math.max(pv.principal, 0))}</span> al saldo ·
              saldo nuevo <strong className="num">{show(pv.balance)}</strong>
            </p>
            {pv.interest === 0 && d.rate > 0 && (
              <p className="text-xs text-muted-foreground">(los intereses de este mes ya se cobraron en un pago anterior)</p>
            )}
            {!validDate && date !== "" && <p role="alert" className="text-[var(--fy-rose)]">La fecha no puede ser futura.</p>}
            {full && <p role="alert" className="text-[var(--fy-rose)]">Llegaste al máximo de {MAX_TOTAL_PAYMENTS} pagos guardados. Borra pagos antiguos para registrar más.</p>}
            {tooBig && (
              <p role="alert" className="text-[var(--fy-rose)]">
                Tu presupuesto ya no tiene espacio para más registros. Borra pagos o gastos antiguos para registrar este pago.
              </p>
            )}
            {pv.principal < 0 && (
              <p role="alert" className="rounded-xl bg-[var(--fy-rose-bg)] px-3 py-2 text-[var(--fy-rose)]">
                Este pago no cubre los intereses: el saldo sube {show(-pv.principal)}
              </p>
            )}
            {pv.capped && (
              <div role="status" className="flex flex-wrap items-center gap-2">
                <span>Para saldarla basta con {show(pv.payoff)}</span>
                <button type="button" className={`${secondaryBtn} min-h-11`} onClick={() => setAmount(pv.payoff)}>
                  Pagar el total
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="fy-primary fy-focus inline-flex min-h-11 items-center justify-center rounded-full px-5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canSave}
              onClick={save}
            >
              Guardar pago
            </button>
            <button type="button" className={secondaryBtn} onClick={() => setOpen(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {payments.length > 0 && (
        <details className="rounded-[14px] bg-muted px-3 py-1">
          <summary className="fy-focus flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Historial de pagos ({payments.length})
          </summary>
          <ul className="divide-y divide-border">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center gap-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                    <span>{fmtDate(p.date)}</span>
                    <strong className="num">{show(p.amount)}</strong>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {show(p.interest)} intereses · {p.principal < 0 ? `el saldo subió ${show(-p.principal)}` : `${show(p.principal)} al saldo`}
                  </div>
                </div>
                <DeleteButton
                  label={`Borrar pago de ${show(p.amount)} del ${fmtDate(p.date)}`}
                  onClick={() => {
                    if (window.confirm("¿Borrar este pago? El saldo se ajusta como si no lo hubieras hecho.")) {
                      patchDebt((i) => removePayment(i, p.id));
                    }
                  }}
                />
              </li>
            ))}
          </ul>
          {payments.length >= MAX_PAYMENTS && (
            <p className="pb-2 text-xs text-muted-foreground">Se guardan los últimos {MAX_PAYMENTS} pagos.</p>
          )}
        </details>
      )}
    </div>
  );
}
