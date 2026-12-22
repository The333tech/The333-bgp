import type { ReactNode } from "react";

export function DataTable({ className, label, columns, children }: {
  className: string;
  label: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <div className="table-scroll">
      <table className={`data-table ${className}`} aria-label={label}>
        <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
