import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { IconX } from "@tabler/icons-react";
import { type AuthState, apiFetch } from "../api/client";
import type { RuntimeSettingsResponse } from "../types/api";
import { DEFAULT_TIME_ZONE, TIME_ZONE_OPTIONS, formatDate, formatDurationSeconds, routeScheduleLabel } from "../lib/format";

export function TimeSettingsModal({
  timeZone,
  onChange,
  onClose
}: {
  timeZone: string;
  onChange: (timeZone: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(timeZone);
  const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;

  const apply = (nextTimeZone: string) => {
    setDraft(nextTimeZone);
    onChange(nextTimeZone);
  };

  return (
    <motion.div
      className="modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      onClick={onClose}
    >
      <motion.div
        className="time-modal"
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.18 }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-title">
          <div>
            <h2>Настройка времени</h2>
            <div className="panel-subtitle">
              Формат портала: HH:MM, DD-MM-YYYY
            </div>
          </div>
          <button type="button" className="icon-button" aria-label="Закрыть настройки времени" title="Закрыть" onClick={onClose}><IconX size={18} /></button>
        </div>

        <div className="field">
          <label>TimeZone</label>
          <select
            className="select-input"
            value={draft}
            onChange={(event) => apply(event.target.value)}
          >
            {[...new Set([timeZone, browserTimeZone, ...TIME_ZONE_OPTIONS])].map((zone) => (
              <option key={zone} value={zone}>{zone}</option>
            ))}
          </select>
        </div>

        <div className="time-preview-card">
          <div className="metric-label">Предпросмотр</div>
          <div className="metric-value">{formatDate(new Date().toISOString(), draft)}</div>
          <div className="metric-note">Выбранная зона: {draft}</div>
        </div>

        <div className="timezone-actions">
          <button className="ghost-button" onClick={() => apply(browserTimeZone)}>
            Браузер: {browserTimeZone}
          </button>
          <button className="ghost-button" onClick={() => apply("UTC")}>
            UTC
          </button>
          <button className="primary-button" onClick={() => apply("Asia/Krasnoyarsk")}>
            Asia/Krasnoyarsk
          </button>
        </div>

        <div className="footer-note">
          Backend отдаёт timestamps в UTC. Портал отображает их в выбранной TimeZone.
        </div>
      </motion.div>
    </motion.div>
  );
}

export function RouteAutoUpdateModal({
  auth,
  current,
  onSaved,
  onClose
}: {
  auth: AuthState;
  current: RuntimeSettingsResponse | null;
  onSaved: (settings: RuntimeSettingsResponse) => void;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<RuntimeSettingsResponse | null>(current);
  const [enabled, setEnabled] = useState(current?.route_auto_update.enabled ?? true);
  const [intervalMinutes, setIntervalMinutes] = useState(current?.route_auto_update.interval_minutes ?? 360);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);
  const settingsInitializedRef = useRef(false);

  useEffect(() => {
    if (current && !settingsInitializedRef.current) {
      setSettings(current);
      setEnabled(current.route_auto_update.enabled);
      setIntervalMinutes(current.route_auto_update.interval_minutes);
      settingsInitializedRef.current = true;
      return;
    }
    if (settingsInitializedRef.current) return;
    void apiFetch<RuntimeSettingsResponse>("/api/runtime-settings", auth)
      .then((payload) => {
        setSettings(payload);
        setEnabled(payload.route_auto_update.enabled);
        setIntervalMinutes(payload.route_auto_update.interval_minutes);
        settingsInitializedRef.current = true;
      })
      .catch((error) => {
        setStatusError(true);
        setStatusText(error instanceof Error ? error.message : String(error));
      });
  }, [auth, current]);

  const minimum = settings?.route_auto_update.minimum_minutes ?? 5;
  const maximum = settings?.route_auto_update.maximum_minutes ?? 10080;
  const valid = Number.isInteger(intervalMinutes) && intervalMinutes >= minimum && intervalMinutes <= maximum;

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setStatusError(false);
    setStatusText(null);
    try {
      const payload = await apiFetch<RuntimeSettingsResponse>("/api/runtime-settings", auth, {
        method: "PUT",
        body: JSON.stringify({
          route_auto_update: {
            enabled,
            interval_minutes: intervalMinutes,
          },
        }),
      });
      setSettings(payload);
      onSaved(payload);
      setStatusText("Настройки автообновления маршрутов сохранены.");
    } catch (error) {
      setStatusError(true);
      setStatusText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={onClose}>
      <motion.div
        className="time-modal route-auto-update-modal"
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.18 }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-title">
          <div>
            <h2>Автообновление маршрутов</h2>
            <div className="panel-subtitle">{current || settings
              ? routeScheduleLabel((current ?? settings)!.route_auto_update)
              : "Проверка расписания…"}</div>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Закрыть настройки" title="Закрыть"><IconX size={18} /></button>
        </div>

        <label className="settings-toggle-row">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>
            <strong>{enabled ? "Автообновление включено" : "Автообновление выключено"}</strong>
            <small>Ручное обновление маршрутов продолжит работать независимо от этого переключателя.</small>
          </span>
        </label>

        <label className="field">
          <span>Интервал, минут</span>
          <input
            type="number"
            min={minimum}
            max={maximum}
            step={1}
            value={intervalMinutes}
            onChange={(event) => setIntervalMinutes(Number(event.target.value))}
          />
          <small>Сейчас: {formatDurationSeconds(intervalMinutes * 60)}. Допустимо от {minimum} до {maximum} минут.</small>
        </label>

        {statusText && <div className={`backup-status ${statusError ? "bad" : "ok"}`}><strong>{statusText}</strong></div>}

        <div className="timezone-actions">
          <button className="ghost-button" type="button" onClick={onClose}>Закрыть</button>
          <button className="primary-button" type="button" disabled={busy || !valid} onClick={save}>
            {busy ? "Сохраняю..." : "Сохранить настройки"}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
