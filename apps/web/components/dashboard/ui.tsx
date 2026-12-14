"use client";

import { useId } from "react";

export function MoneyField({
  label,
  value,
  onChange,
  hint,
  error,
  unit = "USDG",
  disabled,
  inputMode = "decimal",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  error?: string | null;
  unit?: string;
  disabled?: boolean;
  inputMode?: "decimal" | "numeric";
}) {
  const id = useId();
  return (
    <div className="entry">
      <label htmlFor={id}>{label}</label>
      <div className="entry-wrap">
        <input
          id={id}
          className="entry-box has-unit tnum"
          inputMode={inputMode}
          autoComplete="off"
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-e` : hint ? `${id}-h` : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="entry-unit" aria-hidden="true">
          {unit}
        </span>
      </div>
      {error ? (
        <span id={`${id}-e`} className="entry-error">
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-h`} className="entry-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function TextField({
  label,
  value,
  onChange,
  hint,
  error,
  placeholder,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  error?: string | null;
  placeholder?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="entry">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="entry-box"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-e` : hint ? `${id}-h` : undefined}
        onChange={(e) => onChange(e.target.value.trim())}
      />
      {error ? (
        <span id={`${id}-e`} className="entry-error">
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-h`} className="entry-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/** Validates a USDG amount typed by a person. Returns an error sentence or null. */
export function amountError(value: string, { allowZero = false, max }: { allowZero?: boolean; max?: number } = {}): string | null {
  const v = value.trim();
  if (!v) return "Enter an amount.";
  if (!/^\d+(\.\d{1,6})?$/.test(v)) return "Use a number like 25 or 12.5, with at most 6 decimals.";
  const n = Number(v);
  if (!allowZero && n === 0) return "Enter an amount above zero.";
  if (max !== undefined && n > max) return `That is more than the ${max.toLocaleString("en-US")} USDG available.`;
  return null;
}

export function addressError(value: string): string | null {
  if (!value) return "Enter an address.";
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return "An address is 0x followed by 40 letters and numbers.";
  return null;
}
