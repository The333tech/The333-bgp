import type { ReactNode } from "react";

export function DialogPanel({ className, label, children }: {
  className: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="modal-backdrop" role="presentation">
      <div className={className} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>
  );
}
