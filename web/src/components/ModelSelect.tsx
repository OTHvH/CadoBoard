import type { OpenAiView } from "@shared/types";

export function ModelSelect({
  value,
  modelLabel,
  freeModels,
  openai,
  freeEnabled,
  disabled,
  onChange,
}: {
  /** Raw assignment: "kado" | "openai" | "free:<model>". */
  value: string | undefined;
  modelLabel: string;
  freeModels: string[];
  openai?: OpenAiView;
  freeEnabled: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const raw = value ?? "kado";
  const known =
    raw === "kado" ||
    raw === "openai" ||
    (raw.startsWith("free:") && freeModels.includes(raw.slice(5)));
  const current = known ? raw : "kado";

  return (
    <select
      className="model-select"
      value={current}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      aria-label="Model routing for this chip"
    >
      <option value="kado">{`Kado · ${modelLabel.replace(/^Kado(?: Standard)? · /, "")}`}</option>
      <option value="openai" disabled={!openai?.enabled}>
        {openai?.enabled ? `OpenAI · ${openai.model}` : "OpenAI · dormant (add key in .env)"}
      </option>
      <optgroup label={freeEnabled ? "Free pool · keyless" : "Free pool · disabled"}>
        {freeModels.map((model) => (
          <option key={model} value={`free:${model}`} disabled={!freeEnabled}>
            {model}
          </option>
        ))}
      </optgroup>
    </select>
  );
}
