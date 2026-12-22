import type { UpdateHistoryRecord } from "../types/api";
import { formatDate, formatCount, formatDurationSeconds } from "./format";

export function triggerLabel(trigger: string): string {
  if (!trigger) return "запуск не указан";
  const labels: Record<string, string> = {
    history_parse_failed: "ошибка чтения истории",
    startup: "запуск",
    manual: "ручное обновление",
    auto: "автообновление",
    apply_last_good: "последний удачный",
    manual_failed: "ошибка ручного обновления",
    route_exclusions: "исключения",
    route_exclusions_failed: "ошибка исключений",
    source_toggle: "изменение источника",
    source_toggle_failed: "ошибка изменения источника",
    auto_failed: "ошибка автообновления",
    startup_failed: "ошибка запуска"
  };

  return labels[trigger] ?? trigger;
}

export function historyTriggerClass(trigger: string): string {
  if (trigger?.includes("failed")) return "bad";
  if (trigger === "startup") return "startup";
  if (trigger === "manual") return "manual";
  if (trigger === "auto") return "auto";
  if (trigger === "apply_last_good") return "last-good";
  return "other";
}

export function historyStatusTone(item: UpdateHistoryRecord): "ok" | "warn" | "bad" {
  if (!item.ok) return "bad";
  if ((item.added ?? 0) > 0 || (item.deleted ?? 0) > 0) return "warn";
  return "ok";
}

export function historyRouteSetLabel(item: UpdateHistoryRecord): string {
  const sourceCount = item.selected_sources?.length ?? 0;
  const serviceCount = item.selected_services?.length ?? 0;
  if (sourceCount > 0 || serviceCount > 0) {
    const parts: string[] = [];
    if (sourceCount > 0) parts.push(`${sourceCount} ист.`);
    if (serviceCount > 0) parts.push(`${serviceCount} мод.`);
    return parts.join(" · ");
  }
  if (item.selected_source) return item.selected_source;
  if (item.trigger === "apply_last_good" || item.mode === "apply_last_good") return "снимок last-good";
  if (item.trigger?.includes("failed") || item.mode?.includes("failed")) return "источник не применялся";
  return "источник не указан";
}

export function formatHistoryDuration(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value < 60) return `${value.toFixed(value < 10 ? 1 : 0)} сек`;
  return formatDurationSeconds(value);
}

export function settingsChangeLabel(item: UpdateHistoryRecord) {
  const labels: Record<string, string> = { modules: "модули", sources: "источники",
    publication: "пауза BGP", exclusions: "исключения", community: "Community" };
  return item.settings_changed?.map(key => labels[key] ?? key).join(", ");
}

export function historyEventHelp(item: UpdateHistoryRecord): string {
  const details = [
    item.operation_id && `Операция: ${item.operation_id}`,
    item.compared_to && `Сравнение с успешным применением: ${item.compared_to}`,
    settingsChangeLabel(item) && `Изменённые настройки: ${settingsChangeLabel(item)}`,
    item.coverage_added_addresses != null && `Охват IPv4: +${formatCount(item.coverage_added_addresses)} / −${formatCount(item.coverage_removed_addresses ?? 0)} адресов`,
  ].filter(Boolean).join("\n");
  return `Событие истории:
1. Запуск: ${triggerLabel(item.trigger)};
2. Статус: ${item.ok ? "успешно" : "ошибка"};
3. Время: ${formatDate(item.time)};
4. Источник/набор: ${historyRouteSetLabel(item)};
5. Итог маршрутов: ${item.final_count ?? "—"};
6. Добавлено: ${item.added ?? "—"};
7. Удалено: ${item.deleted ?? "—"};
8. Без изменений: ${item.unchanged ?? "—"};
9. Длительность: ${formatHistoryDuration(item.duration_seconds)}${item.error ? `\nОшибка: ${item.error}` : ""}
${details}`;
}
