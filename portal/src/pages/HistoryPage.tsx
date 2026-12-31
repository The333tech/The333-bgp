import { useState } from "react";
import { motion } from "motion/react";
import type { PortalData } from "../types/portal";
import type { RecoveryEvent } from "../types/api";
import { formatDate, formatRuUnit } from "../lib/format";
import {
  triggerLabel,
  historyTriggerClass,
  historyStatusTone,
  historyRouteSetLabel,
  formatHistoryDuration,
  settingsChangeLabel,
  historyEventHelp,
} from "../lib/history";
import { InfoTip } from "../components/ui/Hints";
import { MetricCard } from "../components/ui/Cards";
import { portalEventTimestamp, jobToPortalEvent } from "../components/RouteTasks";

const recoveryMessages: Record<string, string> = {
  address: "Ожидание IP-адреса сервера",
  configuration: "Параметры контейнера или сети отличаются от настроек проекта",
  stopped: "Контейнер остановлен. Автозапуск пропущен",
  transition: "Контейнер меняет состояние",
  network: "Сеть контейнера ещё не готова",
  port: "Порт не привязан к адресу сервера",
  health: "Ожидание готовности контейнеров",
  portal: "Портал не отвечает",
  proxy: "Портал пока не видит backend или GoBGP",
  routes: "Ожидание готовности таблицы маршрутов",
  peer: "Нет связи с одним или несколькими BGP-пирами",
  paused: "Сервисы готовы. Публикация BGP остаётся на паузе",
  ready: "Портал, таблица маршрутов и BGP-пиры готовы",
  inspect: "Не удалось проверить контейнеры или сеть Docker",
  unavailable: "Не удалось проверить готовность сервисов",
  manual: "Прерванное обновление требует проверки на сервере",
  images: "Не удалось подтвердить версии и образы контейнеров",
};

const recoveryActions: Record<string, string> = {
  start: "Запуск после получения IP",
  network: "Восстановлено подключение к сети",
  backup_start: "Backend запущен после прерванного копирования",
  verified: "Проверена прежняя версия. Обновление не применялось",
};

function recoveryEvent(row: RecoveryEvent): ReturnType<typeof jobToPortalEvent> {
  const ready = row.code === "ready" || row.code === "paused";
  const manual = ["manual", "images", "configuration"].includes(row.code);
  return {
    id: `recovery:${row.time}`, time: row.time,
    title: "Проверка запуска", subtitle: formatDate(row.time),
    statusLabel: ready ? "Готово" : manual ? "Нужна проверка" : "Не готово",
    tone: ready ? "ok" : manual ? "bad" : "warn",
    summary: [...row.actions.map(action => recoveryActions[action]),
      recoveryMessages[row.code] ?? "Состояние не определено"].filter(Boolean).join(" · "),
  };
}

export function HistoryPage({ data }: { data: PortalData }) {
  const [limit, setLimit] = useState(25);
  const history = data.history?.history ?? [];
  const records = history.slice(-limit).reverse();
  const okCount = history.filter((item) => item.ok).length;
  const failCount = history.length - okCount;
  const failedRecords = history
    .filter((item) => !item.ok)
    .slice(-5)
    .reverse();
  const failHelp = failCount > 0
    ? failedRecords
      .map((item) => {
        const parts = [
          formatDate(item.time),
          triggerLabel(item.trigger),
          historyRouteSetLabel(item),
          item.error || "Ошибка без дополнительного описания"
        ];

        return parts.filter(Boolean).join(" · ");
      })
      .join("\n")
    : "Ошибок в истории маршрутов нет.";
  const latest = history[history.length - 1] ?? null;
  const changedCount = history.filter((item) => (item.added ?? 0) > 0 || (item.deleted ?? 0) > 0).length;
  const events = [
    ...(data.jobs?.jobs ?? []).map(jobToPortalEvent),
    ...(data.history?.recovery ?? []).map(recoveryEvent),
  ];
  const projectEvents = events
    .sort((a, b) => portalEventTimestamp(b) - portalEventTimestamp(a))
    .slice(0, limit);

  return (
    <motion.div className="dashboard" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <div className="compact-summary-grid history-summary-grid">
        <MetricCard label="Записей" value={data.history?.count ?? history.length} note="update_history.jsonl" />
        <MetricCard label="Успешно" value={okCount} note="без ошибок" tone="ok" />
        <MetricCard label="Изменяли RIB" value={changedCount} note="добавление или удаление" tone="blue" />
        <MetricCard
          label="Ошибки"
          value={failCount}
          note={failCount > 0 ? "детали в подсказке" : "не требуют внимания"}
          tone={failCount > 0 ? "bad" : "ok"}
          help={failHelp}
        />
      </div>

      <div className="history-panels-grid">
        <div className="panel-card compact-panel history-panel">
          <div className="panel-title history-panel-title">
            <div>
              <h2>История обновлений маршрутов</h2>
              <div className="panel-subtitle">
                Показано {records.length} из {data.history?.count ?? 0} записей
                {latest && <> · последнее: {formatDate(latest.time)}</>}
              </div>
            </div>

            <div className="history-limit-switcher" aria-label="Количество записей истории">
              {[10, 25, 50, 100].map((value) => (
                <button
                  key={value}
                  className={limit === value ? "active" : ""}
                  onClick={() => setLimit(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

          <div className="list scroll-list history-scroll-list">
            {records.map((item, index) => (
              <div className={`history-entry ${historyStatusTone(item)}`} key={`${item.time}-${index}`}>
                <div className="history-entry-head">
                  <div className="history-entry-main">
                    <div className="history-entry-title">
                      <span className={`history-trigger-pill ${historyTriggerClass(item.trigger)}`}>
                        {triggerLabel(item.trigger)}
                      </span>
                       <strong>{item.final_count == null ? "— маршрутов" : formatRuUnit(item.final_count, "маршрут", "маршрута", "маршрутов")}</strong>
                    </div>
                    <div className="history-entry-subtitle">
                      {formatDate(item.time)} · {historyRouteSetLabel(item)}
                    </div>
                  </div>

                  <span className={`history-status-pill ${item.ok ? "ok" : "bad"}`}>
                    {item.ok ? "Успешно" : "Ошибка"}
                    <InfoTip
                      label={`Детали события ${triggerLabel(item.trigger)}`}
                      text={historyEventHelp(item)}
                    />
                  </span>
                </div>

                <div className="history-change-row">
                  <span className="history-change-chip add">+{item.added ?? "—"}</span>
                  <span className="history-change-chip delete">-{item.deleted ?? "—"}</span>
                  <span className="history-change-chip same">{item.unchanged ?? "—"} без изм.</span>
                  <span className="history-change-chip duration">{formatHistoryDuration(item.duration_seconds)}</span>
                  {item.mode && <span className="history-change-chip mode">режим {item.mode}</span>}
                  {item.operation_id && <span className="history-change-chip mode">#{item.operation_id.slice(0, 8)}</span>}
                </div>
                {!!item.settings_changed?.length && <div className="history-entry-subtitle">Изменения настроек: {settingsChangeLabel(item)}</div>}

                {item.error && <div className="history-error-text">{item.error}</div>}
              </div>
            ))}
          </div>
        </div>

        <div className="panel-card compact-panel history-panel project-history-panel">
          <div className="panel-title history-panel-title">
            <div>
              <h2>История событий портала</h2>
              <div className="panel-subtitle">
                Показано {projectEvents.length} из {events.length} задач и системных событий.
              </div>
            </div>
          </div>

          <div className="list scroll-list history-scroll-list">
            {projectEvents.map((event) => (
              <div className={`service-job-row history-project-event ${event.tone}`} key={event.id}>
                <div className="service-job-main">
                  <strong>{event.title}</strong>
                  <span>{event.subtitle}</span>
                </div>

                <div className="service-job-meta">
                  <span className={`pill tiny ${event.tone}`}>{event.statusLabel}</span>
                  <span>{event.summary}</span>
                </div>
              </div>
            ))}
            {!projectEvents.length && <div className="empty-state">Системных событий пока нет.</div>}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
