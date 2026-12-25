import { useState } from "react";

type Props = { id: string; label: string; unit: string; step: number | "any"; value: number; error?: string; help?: string; onChange: (value: number) => void };

/** A number of the settings. While it is being typed it may be empty, which is not used. */
export function SettingsNumber({ id, label, unit, step, value, error, help, onChange }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="settings-field">
      <label className="settings-label" htmlFor={id}>{label}</label>
      <div className="settings-inline">
        <input id={id} type="number" min={0} step={step} value={draft ?? value} aria-invalid={Boolean(error)} aria-describedby={help ? `${id}-help` : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            if (event.target.value.trim() && Number.isFinite(Number(event.target.value))) onChange(Number(event.target.value));
          }} onBlur={() => setDraft(null)} />
        <span>{unit}</span>
      </div>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      {help ? <p className="hint" id={`${id}-help`}>{help}</p> : null}
    </div>
  );
}
