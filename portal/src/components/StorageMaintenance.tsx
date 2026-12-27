import { useState } from "react";
import { IconDatabase, IconTrash } from "@tabler/icons-react";
import { apiFetch, type AuthState } from "../api/client";
import { formatBytes } from "../lib/format";
import { DialogPanel } from "./ui/DialogPanel";

const reasons = {
  pending: "Результат операции не подтверждён",
  rolled_back: "После отката недостаточно новых успешных обновлений",
  succeeded: "Резерв для возврата к предыдущей версии",
};
const categories = { project: "Файлы проекта", data: "Данные", updates: "Каталог копий", zip: "ZIP портала" };
type Report = {
  sizes: Record<keyof typeof categories, number | null>;
  protected: Record<string, keyof typeof reasons>;
  keep: number;
  unmanaged_archives: { count: number; logical_bytes: number };
  free_bytes: number | null;
  plan_id: string | null;
  blocked: boolean;
  skipped: number;
  archives: string[];
  archive_bytes: number;
  images: string[];
};

export function StorageMaintenance({ auth, enabled, busy, onBusy }: {
  auth: AuthState; enabled: boolean; busy: boolean; onBusy: (busy: boolean) => void;
}) {
  const [report, setReport] = useState<Report | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const run = async (planId?: string) => {
    if (busy) return;
    setConfirm(false);
    setReport(null);
    setError("");
    onBusy(true);
    setMessage(planId ? "Перепроверяю список и выполняю очистку..." : "Проверяю архивы и образы Docker...");
    try {
      if (planId) {
        const result = await apiFetch<{ removed_archives: number; removed_images: number }>(
          "/api/product/storage/cleanup", auth, { method: "POST", body: JSON.stringify({ plan_id: planId }) });
        setMessage(`Удалено архивов: ${result.removed_archives}, ссылок Docker: ${result.removed_images}.`);
      } else {
        setReport(await apiFetch<Report>("/api/product/storage", auth, { cache: "no-store" }));
        setMessage("");
      }
    } catch (err) {
      setMessage("");
      setError((err instanceof Error ? err.message : "Нет ответа от сервера.") +
        (planId ? " Результат очистки не подтверждён. Получите новый отчёт." : ""));
    } finally {
      onBusy(false);
    }
  };
  return <section className="panel-card compact-panel storage-review" aria-label="Хранилище">
    <div className="panel-title">
      <h2>Хранилище</h2>
      <button className="ghost-button" type="button" disabled={busy} onClick={() => void run()}>
        <IconDatabase size={16} />{report ? "Обновить отчёт" : "Проверить место"}
      </button>
    </div>
    {message && <div role="status">{message}</div>}
    {error && <div role="alert" className="action-status-box bad">{error}</div>}
    {report && <>
      <dl>
        <div><dt>Свободно на разделе</dt><dd>{formatBytes(report.free_bytes)}</dd></div>
        {Object.entries(categories).map(([key, title]) =>
          <div key={key}><dt>{title}</dt><dd>{formatBytes(report.sizes[key as keyof typeof categories])}</dd></div>)}
      </dl>
      <details>
        <summary>Под защитой · комплектов: {Object.keys(report.protected).length}</summary>
        <p>Текущая установка, используемые образы и ZIP портала не удаляются. Для отката сохраняется не менее {report.keep} проверенных комплектов, если они есть.</p>
        {Object.entries(report.protected).map(([file, reason]) =>
          <p key={file}><code>{file}</code> · {reasons[reason]}</p>)}
        <p>Архивы вне реестра: {report.unmanaged_archives.count} ({formatBytes(report.unmanaged_archives.logical_bytes)}). Остаются до ручной проверки.</p>
        {report.skipped > 0 && <p>Пропущено при проверке: {report.skipped}. Уточните причину в отчёте на сервере.</p>}
      </details>
      {report.blocked ? <p className="action-status-box warn">Не подтверждён достаточный резерв для отката. Очистка заблокирована.</p> :
        !report.plan_id ? <p>Для безопасной очистки ничего нет.</p> :
        <div className="route-lookup-probe">
          <span>Архивы: {report.archives.length} ({formatBytes(report.archive_bytes)}) · ссылки Docker: {report.images.length}</span>
          {enabled ? <button className="ghost-button" type="button" disabled={busy} onClick={() => setConfirm(true)}>
            Посмотреть список
          </button> : <span>Управление обновлениями выключено.</span>}
        </div>}
      {confirm && report.plan_id && <DialogPanel className="source-preview-modal" label="Очистка хранилища">
        <h2>Удалить старые копии?</h2>
        <p>В списке только архивы обновлений и ссылки на образы The333-BGP. Общие слои Docker могут остаться на диске.</p>
        <ul>{[...report.archives, ...report.images].map(item => <li key={item}><code>{item}</code></li>)}</ul>
        <div className="timezone-actions">
          <button autoFocus type="button" className="ghost-button" onClick={() => setConfirm(false)}>Отмена</button>
          <button type="button" className="danger-button" disabled={busy || !enabled} onClick={() => {
            if (report.plan_id) void run(report.plan_id);
          }}><IconTrash size={16} />Удалить по списку</button>
        </div>
      </DialogPanel>}
    </>}
  </section>;
}
