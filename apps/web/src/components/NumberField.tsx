/**
 * Campo numerico con bozza locale: mentre si scrive il valore non viene applicato
 * (niente stati intermedi come "" o "1." nel progetto o nelle Impostazioni); si
 * applica con Invio o uscendo dal campo, Esc annulla. Accetta la virgola decimale.
 * Un testo non numerico, o rifiutato da `isValid`, torna al valore precedente.
 */
import { cn } from "cn";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { formatNumber, parseNumberText } from "@/lib/number";

type InputProps = Omit<ComponentProps<"input">, "value" | "onChange" | "type" | "defaultValue">;

export interface NumberFieldProps extends InputProps {
  value: number | undefined;
  onCommit: (value: number) => void;
  /** Filtro aggiuntivo (intervallo, intero): se `false` il valore non si applica. */
  isValid?: (value: number) => boolean;
  /** Errore esterno (diagnostica) da evidenziare sul campo. */
  invalid?: boolean;
}

export function NumberField({
  value,
  onCommit,
  isValid,
  invalid,
  className,
  onBlur,
  onKeyDown,
  onFocus,
  ...props
}: NumberFieldProps) {
  const [draft, setDraft] = useState(formatNumber(value));
  const [rejected, setRejected] = useState(false);
  const editing = useRef(false);
  /** Esc: l'uscita dal campo che segue non deve applicare la bozza. */
  const cancelled = useRef(false);

  // Allinea la bozza al valore esterno (undo, import, reset) quando non si sta scrivendo.
  useEffect(() => {
    if (!editing.current) setDraft(formatNumber(value));
  }, [value]);

  const commit = () => {
    const n = parseNumberText(draft);
    if (n === null || (isValid && !isValid(n))) {
      setRejected(draft.trim() !== "" && draft !== formatNumber(value));
      setDraft(formatNumber(value));
      return;
    }
    setRejected(false);
    setDraft(formatNumber(n));
    if (n !== value) onCommit(n);
  };

  return (
    <Input
      {...props}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      value={draft}
      aria-invalid={invalid || rejected || undefined}
      // Bozza non confermata: Esc la annulla senza chiudere un eventuale dialog.
      data-draft-pending={draft !== formatNumber(value) || undefined}
      className={cn("tabular-nums", className)}
      onFocus={(e) => {
        editing.current = true;
        onFocus?.(e);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        editing.current = false;
        if (cancelled.current) cancelled.current = false;
        else commit();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          commit();
        } else if (e.key === "Escape") {
          setDraft(formatNumber(value));
          setRejected(false);
          cancelled.current = true;
          e.currentTarget.blur();
        }
        onKeyDown?.(e);
      }}
    />
  );
}
