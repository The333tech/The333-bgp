import type { RuntimeSettingsResponse } from "../types/api";

export const DEFAULT_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export const TIME_ZONE_OPTIONS = Array.from(new Set([
  DEFAULT_TIME_ZONE,
  "UTC",
  "Europe/Moscow",
  "Europe/Berlin",
  "Asia/Almaty",
  "Asia/Novosibirsk",
  "Asia/Krasnoyarsk"
]));

export function getStoredPortalTimeZone(): string {
  return localStorage.getItem("the333.portal.timeZone") || DEFAULT_TIME_ZONE;
}

export function storePortalTimeZone(timeZone: string): void {
  localStorage.setItem("the333.portal.timeZone", timeZone);
}

export function formatDate(value?: string, timeZone = getStoredPortalTimeZone()): string {
  if (!value) return "—";

  try {
    const date = new Date(value);

    const parts = new Intl.DateTimeFormat("ru-RU", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour12: false
    }).formatToParts(date);

    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";

    return `${get("hour")}:${get("minute")}, ${get("day")}-${get("month")}-${get("year")}`;
  } catch {
    return value;
  }
}

export function formatRuUnit(value: number, one: string, few: string, many: string): string {
  const rounded = Math.round(value);
  const absolute = Math.abs(rounded);
  const lastTwo = absolute % 100;
  const lastOne = absolute % 10;

  let unit = many;

  if (lastTwo < 11 || lastTwo > 14) {
    if (lastOne === 1) {
      unit = one;
    } else if (lastOne >= 2 && lastOne <= 4) {
      unit = few;
    }
  }

  return `${rounded} ${unit}`;
}

export function routeCountLabel(value: number | null): string {
  return value == null ? "—" : formatRuUnit(value, "маршрут", "маршрута", "маршрутов");
}

export function formatCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("ru-RU").format(value);
}

export function formatBytes(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";

  const units = ["Б", "КБ", "МБ", "ГБ"];
  let size = Math.max(0, value);
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  const digits = unitIndex === 0 || size >= 10 ? 0 : 1;
  return `${size.toFixed(digits)} ${units[unitIndex]}`;
}

export function formatDurationSeconds(value: unknown): string {
  const seconds = Number(value);

  if (!Number.isFinite(seconds)) return "—";

  if (seconds < 60) {
    return formatRuUnit(seconds, "секунда", "секунды", "секунд");
  }

  if (seconds < 3600) {
    const minutes = seconds / 60;

    if (Number.isInteger(minutes)) {
      return formatRuUnit(minutes, "минута", "минуты", "минут");
    }

    return `${minutes.toFixed(1)} минуты`;
  }

  if (seconds < 86400) {
    const hours = seconds / 3600;

    if (Number.isInteger(hours)) {
      return formatRuUnit(hours, "час", "часа", "часов");
    }

    return `${hours.toFixed(1)} часа`;
  }

  const days = seconds / 86400;

  if (Number.isInteger(days)) {
    return formatRuUnit(days, "день", "дня", "дней");
  }

  return `${days.toFixed(1)} дня`;
}

export function formatCompactUptime(value: unknown): string {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const wholeMinutes = Math.floor(seconds / 60);
  const days = Math.floor(wholeMinutes / 1440);
  const hours = Math.floor((wholeMinutes % 1440) / 60);
  const minutes = wholeMinutes % 60;
  if (days > 0) return `${days} д ${hours} ч`;
  if (hours > 0) return `${hours} ч ${minutes} мин`;
  return `${minutes} мин`;
}

export function formatPercent(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "—";
  }

  if (value > 0 && value < 10) {
    return `${value.toFixed(1)}%`;
  }

  return `${Math.round(value)}%`;
}

export function statusClass(ok?: boolean): "ok" | "warn" | "bad" {
  if (ok === true) return "ok";
  if (ok === false) return "bad";
  return "warn";
}

export function routeScheduleLabel(route: RuntimeSettingsResponse["route_auto_update"]) {
  switch (route.schedule_state) {
    case "disabled": return "По расписанию не запускается";
    case "paused": return "Ожидание возобновления BGP";
    case "maintenance": return "Ожидание завершения обновления";
    case "exclusions": return "Проверьте исключения маршрутов";
    case "running": return "Идёт сбор маршрутов";
    case "due": return "Сбор ожидает запуска";
    default: return route.next_run_at
      ? `${route.schedule_state === "retry" ? "Повтор" : "Следующий сбор"}: ${formatDate(route.next_run_at)}`
      : formatDurationSeconds(route.interval_seconds);
  }
}
