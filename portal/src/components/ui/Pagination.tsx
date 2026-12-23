import { useLayoutEffect, useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";

const sizes = [25, 50, 100, 200];
const defaultSize = 50;

function readSize(key: string) {
  try {
    const size = Number(localStorage.getItem(key));
    return sizes.includes(size) ? size : defaultSize;
  } catch {
    return defaultSize;
  }
}

export function useCardPages<T>(list: "catalog" | "discovery", items: T[], filters: string[]) {
  const key = `the333.services.${list}.pageSize`;
  const [pageSize, setPageSize] = useState(() => readSize(key));
  const [requested, setPage] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requested, totalPages);
  const offset = (page - 1) * pageSize;
  const filterKey = JSON.stringify(filters);

  useLayoutEffect(() => { setPage(1); }, [filterKey]);
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [page, pageSize, filterKey]);
  useLayoutEffect(() => {
    if (requested > totalPages) setPage(totalPages);
  }, [requested, totalPages]);

  function resize(value: number) {
    if (!sizes.includes(value)) return;
    setPageSize(value);
    setPage(1);
    try {
      localStorage.setItem(key, String(value));
    } catch {
      // The selection still works when browser storage is disabled.
    }
  }

  return {
    items: items.slice(offset, offset + pageSize),
    scrollRef,
    reset: () => setPage(1),
    controls: { page, pageSize, total, totalPages, offset, onPageChange: setPage, resize }
  };
}

export function PaginationControl({
  page, total, pageSize, totalPages, offset, onPageChange, resize
}: ReturnType<typeof useCardPages>["controls"]) {
  return (
    <div className="service-pagination" role="group" aria-label="Постраничный просмотр">
      <label>По
        <select aria-label="Карточек на странице" value={pageSize}
          onChange={event => resize(Number(event.currentTarget.value))}>
          {sizes.map(size => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <span aria-live="polite">{total ? offset + 1 : 0}-{Math.min(total, offset + pageSize)} из {total}</span>
      <div>
        <button
          className="icon-button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          type="button"
          aria-label="Предыдущая страница"
        >
          <IconChevronLeft size={16} stroke={2.2} />
        </button>
        <strong>{page}/{totalPages}</strong>
        <button
          className="icon-button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          type="button"
          aria-label="Следующая страница"
        >
          <IconChevronRight size={16} stroke={2.2} />
        </button>
      </div>
    </div>
  );
}
