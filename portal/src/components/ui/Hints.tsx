import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconAlertTriangle } from "@tabler/icons-react";

function Tooltip({ anchor, id, text, pinned, close }: {
  anchor: React.RefObject<HTMLElement | null>;
  id: string;
  text: string;
  pinned: boolean;
  close: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    function reposition() {
      if (!anchor.current || !panel.current) return;
      const rect = anchor.current.getBoundingClientRect();
      const { width, height } = panel.current.getBoundingClientRect();
      const left = rect.left + (rect.width - width) / 2;
      const below = rect.bottom + 10;
      const top = below + height <= window.innerHeight - 12 ? below : rect.top - height - 10;
      panel.current.style.left = Math.max(12, Math.min(left, window.innerWidth - width - 12)) + "px";
      panel.current.style.top = Math.max(12, Math.min(top, window.innerHeight - height - 12)) + "px";
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !anchor.current?.contains(event.target) &&
          !panel.current?.contains(event.target)) close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    reposition();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [anchor, close, text]);

  return createPortal(
    <div ref={panel} id={id} role="tooltip" className={`the333-tooltip-portal ${pinned ? "pinned" : ""}`} onClick={close}>
      {text}
    </div>,
    document.body
  );
}

function useHint<T extends HTMLElement>(text: string) {
  const ref = useRef<T>(null);
  const id = useId();
  const [mode, setMode] = useState<"closed" | "hover" | "pinned">("closed");
  const pinned = mode === "pinned";
  const show = () => { if (!pinned) setMode("hover"); };
  const hide = () => { if (!pinned) setMode("closed"); };
  return {
    trigger: {
      ref, "aria-describedby": mode === "closed" ? undefined : id,
      onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide,
    },
    pinned,
    toggle: (event: React.SyntheticEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setMode(pinned ? "closed" : "pinned");
    },
    tooltip: mode !== "closed" && <Tooltip anchor={ref} id={id} pinned={pinned} text={text} close={() => setMode("closed")} />,
  };
}

export function InfoTip({
  label,
  text,
  children,
  className = ""
}: {
  label: string;
  text: string;
  children?: React.ReactNode;
  className?: string;
}) {
  const { trigger, pinned, toggle, tooltip } = useHint<HTMLSpanElement>(text);
  return (
    <>
      <span {...trigger}
        className={`info-tip ${children ? "info-content" : "info-icon-tip"} ${className} ${pinned ? "pinned" : ""}`}
        role="button" aria-pressed={pinned} tabIndex={0} aria-label={label}
        onClick={toggle}
        onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") toggle(event); }}
      >
        {children ?? <span className="info-tip-mark" aria-hidden="true">i</span>}
      </span>
      {tooltip}
    </>
  );
}

export function HelpButton({
  className,
  label,
  disabled,
  onClick,
  children,
  helpLabel,
  helpText,
  type = "button"
}: {
  className: string;
  label?: string;
  disabled?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
  helpLabel: string;
  helpText: string;
  type?: "button" | "submit";
}) {
  return (
    <span className="help-control">
      <button
        className={`${className} help-button`}
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        type={type}
      >
        <span className="help-button-label">{children}</span>
      </button>
      <InfoTip label={`Справка: ${helpLabel}`} text={helpText} />
    </span>
  );
}

export function IssueBadge({
  tone,
  label,
  text,
  count
}: {
  tone: "warn" | "bad";
  label: string;
  text: string;
  count: number;
}) {
  return (
    <InfoTip className={`issue-tip ${tone}`} label={label} text={text}>
      <span className={`issue-pill ${tone}`} aria-hidden="true">
        <IconAlertTriangle size={13} stroke={2} />
        <span>{count}</span>
      </span>
    </InfoTip>
  );
}

export function IconActionButton({
  className,
  disabled,
  onClick,
  label,
  helpText,
  children
}: {
  className: string;
  disabled?: boolean;
  onClick?: () => void;
  label: string;
  helpText: string;
  children: React.ReactNode;
}) {
  const { trigger, tooltip } = useHint<HTMLButtonElement>(helpText);
  return (
    <>
      <button {...trigger} className={className} disabled={disabled} aria-label={label} onClick={onClick} type="button">
        {children}
      </button>
      {tooltip}
    </>
  );
}
