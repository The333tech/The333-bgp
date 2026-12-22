import { motion } from "motion/react";
import { InfoTip } from "./Hints";

export function MetricCard({
  label,
  value,
  note,
  tone = "neutral",
  help,
  valueClassName = "",
  onClick,
  ariaLabel
}: {
  label: string;
  value: string | number;
  note?: string;
  tone?: "neutral" | "ok" | "warn" | "bad" | "blue";
  help?: string;
  valueClassName?: string;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const content = (
    <>
      <div>
        <div className="metric-label-row">
          <div className="metric-label">{label}</div>
          {help && <InfoTip label={`Что значит ${label}`} text={help} />}
        </div>
        <div className={`metric-value ${valueClassName}`}>{value}</div>
      </div>
      {note && <div className={`metric-note ${tone}`}>{note}</div>}
    </>
  );

  if (onClick) {
    return (
      <motion.button
        className="metric-card metric-card-button"
        type="button"
        title={ariaLabel}
        onClick={onClick}
      >
        {content}
      </motion.button>
    );
  }

  return (
    <div className="metric-card">
      {content}
    </div>
  );
}
