import { useEffect, useId, useState } from "react";
import { jobIsActive, type PortalJob, jobStatusLabel } from "./useModuleJobs";
import { IconAlertTriangle, IconChevronRight, IconCheck, IconRefresh, IconX } from "@tabler/icons-react";
import type { UpdateHistoryRecord } from "../types/api";
import type { PortalData, ServiceApplyPreviewResponse } from "../types/portal";
import { formatDate, formatCount, formatBytes } from "../lib/format";
import { triggerLabel, historyRouteSetLabel, formatHistoryDuration } from "../lib/history";

function jobOutcome(job: PortalJob): { label: string; tone: "ok" | "warn" | "bad" } {
  // The worker can finish normally while a provider reports a failed refresh.
  const result = job.result_summary;
  if (job.status === "failed" || (job.status === "succeeded" && (result?.ok === false || Number(result?.errors_count) > 0))) {
    return { label: "ошибка", tone: "bad" };
  }
  if (job.status === "succeeded" && Number(result?.warnings_count) > 0) {
    return { label: "с предупреждениями", tone: "warn" };
  }
  return { label: jobStatusLabel(job.status), tone: job.status === "succeeded" ? "ok" : "warn" };
}

export function RouteTaskProgress({ job, pollingFailed }: { job: PortalJob; pollingFailed: boolean }) {
  const started = Date.parse(job.started_at ?? job.created_at ?? "");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 1000)) : 0;
  const preview = job.kind === "service_apply_preview";
  return (
    <div className="route-task-progress">
      {!pollingFailed && <div className="service-job-progress is-indeterminate" role="progressbar" aria-label={job.title ?? "Обработка маршрутов"}>
        <span />
      </div>}
      <div className="route-task-progress-note" role="status">
        {!preview && pollingFailed
          ? "Нет связи с сервером. Статус уточняется, повторно запускать задачу не нужно."
          : elapsed >= 30
            ? `${preview ? "Ожидаем результат расчёта" : "Сервер сообщает: задача выполняется"} · ${formatHistoryDuration(elapsed)}`
            : preview ? "Ожидаем ответ сервера" : "Задача выполняется на сервере"}
      </div>
    </div>
  );
}

export function jobSummaryText(job: PortalJob): string {
  const summary = job.result_summary ?? {};

  if (job.kind === "service_apply_preview") {
    return `итог ${summary.final_count ?? "—"} · +${summary.added ?? "—"} / -${summary.deleted ?? "—"}`;
  }

  if (job.kind === "service_source_refresh") {
    return `провайдеров ${summary.providers_checked ?? "—"} · маршрутов ${summary.accepted ?? "—"} · данных ${formatBytes(Number(summary.total_bytes ?? NaN))}`;
  }

  if (job.kind === "service_candidates_refresh") {
    return `найдено ${summary.total_count ?? "—"} · доступно ${summary.importable_count ?? "—"} · уже в каталоге ${summary.existing_count ?? "—"}`;
  }

  if (job.kind === "route_update") {
    return `итог ${summary.final_count ?? "—"} · +${summary.added ?? "—"} / -${summary.deleted ?? "—"}`;
  }

  if (job.kind === "system_backup") {
    if (summary.skipped === true) {
      return `изменений нет · актуален ${summary.backup_name ?? "последний бэкап"}`;
    }
    return `файлов ${summary.files_count ?? "—"} · размер ${formatBytes(Number(summary.size_bytes ?? NaN))}`;
  }

  if (job.kind === "system_restore") {
    return `восстановлено ${summary.restored_files_count ?? "—"} · safety-бэкап ${summary.pre_restore_backup ?? "—"}`;
  }

  return job.stage ?? "—";
}

type PortalEvent = {
  id: string;
  title: string;
  subtitle: string;
  summary: string;
  statusLabel: string;
  tone: "ok" | "warn" | "bad";
  time?: string | null;
};

export function jobEventTime(job: PortalJob): string | null | undefined {
  return job.finished_at || job.started_at || job.created_at;
}

export function portalEventTimestamp(event: PortalEvent): number {
  const value = Date.parse(event.time ?? "");
  return Number.isFinite(value) ? value : 0;
}

export function jobToPortalEvent(job: PortalJob): PortalEvent {
  const time = jobEventTime(job);
  const { label, tone } = jobOutcome(job);
  const stage = jobIsActive(job) && job.stage ? job.stage : label;

  return {
    id: `job:${job.id}`,
    title: job.title ?? job.kind ?? job.id,
    subtitle: `${stage} · ${formatDate(time ?? undefined)}`,
    summary: job.error || (job.result_summary ? jobSummaryText(job) : ""),
    statusLabel: label,
    tone,
    time
  };
}

function historyToPortalEvent(item: UpdateHistoryRecord, index: number): PortalEvent {
  return {
    id: `history:${item.time ?? index}:${index}`,
    title: `${triggerLabel(item.trigger)} · итоговый список ${item.final_count ?? "—"}`,
    subtitle: `${formatDate(item.time)} · ${historyRouteSetLabel(item)}`,
    summary: `+${item.added ?? "—"} / -${item.deleted ?? "—"} · ${formatHistoryDuration(item.duration_seconds)}`,
    statusLabel: item.ok ? "успешно" : "ошибка",
    tone: item.ok ? "ok" : "bad",
    time: item.time
  };
}

export function buildPortalEvents(data: PortalData): PortalEvent[] {
  const jobEvents = (data.jobs?.jobs ?? [])
    .filter((job) => job.kind !== "route_update" && job.kind !== "service_apply_preview")
    .map(jobToPortalEvent);

  const routeEvents = (data.history?.history ?? [])
    .slice(-24)
    .map(historyToPortalEvent);

  return [...jobEvents, ...routeEvents]
    .sort((a, b) => portalEventTimestamp(b) - portalEventTimestamp(a));
}

export function ModuleJobResult({ job }: { job: PortalJob }) {
  const time = jobEventTime(job);
  const { tone, label } = jobOutcome(job);
  const summary = job.result_summary;
  const stats = summary ? [
    ["final_count", "Всего маршрутов"], ["added", "Добавлено"], ["deleted", "Удалено"],
    ["providers_checked", "Провайдеров"], ["accepted", "Маршрутов"], ["total_count", "Найдено"],
    ["importable_count", "Доступно"], ["existing_count", "В каталоге"],
    ["errors_count", "Ошибок"], ["warnings_count", "Предупреждений"]
  ].flatMap(([key, name]) => typeof summary[key] === "number" ? [`${name}: ${formatCount(summary[key])}`] : []) : [];

  return (
    <div className={`service-job-row task-result ${tone}`}>
      <div className="task-line">
        <strong>{job.title || "Операция модулей"}</strong>
        <span className="task-state">
          {tone === "ok" ? <IconCheck size={16}/> : job.status === "cancelled" ? <IconX size={16}/> : <IconAlertTriangle size={16}/>}
          {label[0].toUpperCase() + label.slice(1)}
        </span>
      </div>
      <span>{[time && formatDate(time), job.duration_seconds != null && formatHistoryDuration(job.duration_seconds)].filter(Boolean).join(" · ")}</span>
      {stats.length > 0 && <span>{stats.join(" · ")}</span>}
      {tone === "bad" && <div className="task-error">{job.error || (job.kind === "service_source_refresh"
        ? "Не все источники обновились. Подробности в разделе «Данные модулей»."
        : "Сервер не сообщил причину ошибки.")}</div>}
    </div>
  );
}

export function reviewPayload(preview: ServiceApplyPreviewResponse) {
  return {
    preview_id: preview.preview_id,
    ...(preview.change?.requires_approval ? { approve_sha256: preview.change.candidate_sha256 } : {})
  };
}

export function ModulePreview({ preview }: { preview: ServiceApplyPreviewResponse }) {
  const diff = preview.diff_vs_current_advertised;
  const change = preview.change;
  const reasons = change?.reasons?.map(reason => ({
    prefix_churn: "смена сетей или Community", coverage_added: "расширение охвата", coverage_removed: "сокращение охвата"
  }[reason] ?? "изменение охвата")).join(", ");
  const added = diff.add_count;
  const removed = diff.delete_count;
  const large = added > 50 || removed > 20;
  const changes = [
    { title: "Добавятся", count: added, items: diff.add_first_50 },
    { title: "Уйдут", count: removed, items: diff.delete_first_50 }
  ];
  return (
    <div className="task-preview">
      <div className="task-line" role="status">
        <strong>Предпросмотр · не применено</strong>
        {preview.time && <span>{formatDate(preview.time)}</span>}
      </div>
      <div className="task-compare">
        <div><span>Сейчас</span><strong>{formatCount(preview.current_advertised?.count)}</strong></div>
        <IconChevronRight size={20} aria-hidden="true" />
        <div><span>По расчёту</span><strong>{formatCount(preview.final.count)}</strong></div>
        <div className="task-delta">
          {added === 0 && removed === 0 && !diff.attribute_count ? <span>Без изменений</span> : <>
            <span>Добавится <b>+{formatCount(added)}</b></span>
            <span>Уйдёт <b>−{formatCount(removed)}</b></span>
            {!!diff.attribute_count && <span>Смена Community <b>{formatCount(diff.attribute_count)}</b></span>}
          </>}
        </div>
      </div>
      {preview.service_routes_enabled === false
        ? <span className="task-warning">На сервере публикация отключена для модулей. В расчёте только база и профили.</span>
        : <div className="task-line"><span>Расчёт действует {formatHistoryDuration(preview.expires_in_seconds)}. При подтверждении повторного сбора не будет.</span></div>}
      {preview.dns && <div className="task-line">
        <span>DNS: {formatCount(preview.dns.fresh)} свежих IP · временно сохранено: {formatCount(preview.dns.retained)}</span>
        {!!preview.dns.fallback_domains && <span className="task-warning">Без свежего ответа: {preview.dns.fallback_domains} дом.</span>}
      </div>}
      {change && <div className="task-line">
        <span>Охват IPv4: +{formatCount(change.coverage_added_addresses)} / −{formatCount(change.coverage_removed_addresses)} адресов</span>
        {preview.widest_added && <span>Самая широкая новая сеть: {preview.widest_added}</span>}
      </div>}
      {preview.blocked_reason ? <strong className="task-warning" role="alert">{preview.blocked_reason}</strong>
        : change?.requires_approval ? <strong className="task-warning" role="alert">Значительное изменение: {reasons || "проверьте охват"}. Перед применением будет создана резервная копия.</strong>
        : large && <span className="task-warning">Много изменений. Проверьте выбранные модули и префиксы перед применением.</span>}
      <details className="task-disclosure">
        <summary><IconChevronRight size={15}/>Состав расчёта{added + removed > 0 ? " и изменения маршрутов" : ""}</summary>
        <div className="task-figures">
          <span>База: {formatCount(preview.base?.count)}</span><span>Модули: {formatCount(preview.services?.route_count)}</span>
          <span>Уже в базе: {formatCount(preview.services?.covered_by_base_count)}</span><span>Вне базы: {formatCount(preview.services?.not_covered_by_base_count)}</span>
          {preview.dns && preview.dns.retained > 0 && <span className="task-prefixes">
            При смене ответа DNS прежние IP сохраняются до {formatHistoryDuration(preview.dns.grace_seconds)}. Это число адресов до агрегации, не дополнительных маршрутов.
          </span>}
          {changes.filter(change => change.count > 0).map(({ title, count, items }) => (
            <div className="task-prefixes" key={title}>
              <strong>{title}: {formatCount(count)}{items?.length && items.length < count ? ` · показано ${items.length}` : ""}</strong>
              {items?.length ? items.map(prefix => <code key={prefix}>{prefix}</code>) : "Список не передан"}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

export function ModuleDataRow({ label, auto, updated, failed, warning, active, disabled, toggle, refresh, children }: {
  label: string;
  auto?: boolean;
  updated?: string | null;
  failed?: boolean;
  warning?: boolean;
  active: boolean;
  disabled: boolean;
  toggle: () => void;
  refresh: () => void;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="module-feed">
      <button type="button" className="module-feed-name" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        <IconChevronRight size={16} aria-hidden="true" />
        <span>
          <strong>{label}</strong>
          <span className={active || warning ? "task-warning" : failed ? "task-error" : ""}>
            {active ? "Обновление в работе" : failed ? "Ошибка обновления" : warning ? "Есть предупреждения" : updated ? formatDate(updated) : "Нет даты обновления"}
          </span>
        </span>
      </button>
      <button type="button" role="switch" aria-checked={auto === true} className="module-auto" disabled={disabled || auto == null}
        aria-label={`Автообновление: ${label}`} title={`Автообновление: ${label}`} onClick={toggle}>
        <span aria-hidden="true"/>Авто
      </button>
      <button type="button" className="task-refresh" disabled={disabled} onClick={refresh}
        aria-label={`Обновить вручную: ${label}`} title={`Обновить вручную: ${label}`}>
        <IconRefresh size={17} aria-hidden="true"/>
      </button>
      <div id={id} className="task-figures" hidden={!expanded}>{children}</div>
    </div>
  );
}
