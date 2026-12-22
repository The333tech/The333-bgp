import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { jobIsActive, jobStatusLabel, type JobStartResponse, type JobsResponse, type PortalJob } from "./useModuleJobs";
import { IconDownload, IconX } from "@tabler/icons-react";
import { type AuthState, apiFetch } from "../api/client";
import type { RuntimeSettingsResponse } from "../types/api";
import type { SystemBackupItem, SystemBackupsResponse } from "../types/portal";
import { downloadAuthenticatedFile } from "../api/download";
import { formatDate, formatRuUnit, formatBytes } from "../lib/format";
import { jobSummaryText } from "./RouteTasks";

function backupTriggerLabel(trigger?: string): string {
  if (trigger === "manual") return "ручной";
  if (trigger === "automatic") return "автоматический";
  if (trigger === "pre_restore") return "перед откатом";
  return trigger || "не указан";
}

export function BackupModal({
  auth,
  onClose,
  onRefresh
}: {
  auth: AuthState;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [payload, setPayload] = useState<SystemBackupsResponse | null>(null);
  const [jobs, setJobs] = useState<PortalJob[]>([]);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [applyRoutes, setApplyRoutes] = useState(true);
  const [busy, setBusy] = useState<"backup" | "restore" | "download" | "delete" | "settings" | null>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoIntervalDays, setAutoIntervalDays] = useState(1);
  const [autoRetention, setAutoRetention] = useState(20);
  const backupSettingsInitializedRef = useRef(false);

  const loadBackups = useCallback(async () => {
    const nextPayload = await apiFetch<SystemBackupsResponse>("/api/system/backups", auth);
    setPayload(nextPayload);
    setSelectedName((current) => {
      if (current && nextPayload.backups.some((item) => item.name === current)) return current;
      return nextPayload.backups[0]?.name ?? null;
    });
  }, [auth]);

  const loadJobs = useCallback(async () => {
    const nextJobs = await apiFetch<JobsResponse>("/api/jobs?limit=12", auth);
    setJobs(nextJobs.jobs.filter((job) => job.kind === "system_backup" || job.kind === "system_restore"));
  }, [auth]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadBackups(), loadJobs()]);
  }, [loadBackups, loadJobs]);

  useEffect(() => {
    refreshAll().catch((error) => setErrorText(error instanceof Error ? error.message : String(error)));
  }, [refreshAll]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshAll().catch(() => undefined);
    }, 3500);

    return () => window.clearInterval(timer);
  }, [refreshAll]);

  useEffect(() => {
    if (!payload?.automatic_backup || backupSettingsInitializedRef.current) return;
    setAutoEnabled(payload.automatic_backup.enabled);
    setAutoIntervalDays(payload.automatic_backup.interval_days);
    setAutoRetention(payload.automatic_backup.retention);
    backupSettingsInitializedRef.current = true;
  }, [payload?.automatic_backup]);

  const activeJob = jobs.find((job) => jobIsActive(job));
  const selectedBackup = payload?.backups.find((item) => item.name === selectedName) ?? null;
  const restoreReady = Boolean(selectedBackup?.restore_supported && confirmation === "ВОССТАНОВИТЬ" && !activeJob && !busy);
  const autoSettings = payload?.automatic_backup;
  const autoSettingsValid = Boolean(
    autoSettings
    && Number.isInteger(autoIntervalDays)
    && autoIntervalDays >= autoSettings.minimum_days
    && autoIntervalDays <= autoSettings.maximum_days
    && Number.isInteger(autoRetention)
    && autoRetention >= autoSettings.minimum_retention
    && autoRetention <= autoSettings.maximum_retention
  );
  const autoBackupStatusText = autoSettings?.last_checked_at
    ? autoSettings.last_result === "unchanged"
      ? `Проверено ${formatDate(autoSettings.last_checked_at)} · изменений нет, актуален ${autoSettings.last_backup_name ?? "последний архив"}.`
      : autoSettings.last_result === "created"
        ? `Создан ${autoSettings.last_backup_name ?? "новый архив"} · ${formatDate(autoSettings.last_checked_at)}.`
        : autoSettings.last_result === "failed"
          ? `Последняя проверка ${formatDate(autoSettings.last_checked_at)} завершилась ошибкой.`
          : `Последняя проверка: ${formatDate(autoSettings.last_checked_at)}.`
    : "Первая проверка будет выполнена по расписанию.";

  const createBackup = async () => {
    setBusy("backup");
    setErrorText(null);
    try {
      await apiFetch<JobStartResponse>("/api/system/backups/job", auth, {
        method: "POST",
        body: JSON.stringify({})
      });
      setStatusText("Создание бэкапа запущено в фоне.");
      await refreshAll();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const saveBackupSettings = async () => {
    const automatic = payload?.automatic_backup;
    if (!automatic) return;
    if (
      autoIntervalDays < automatic.minimum_days
      || autoIntervalDays > automatic.maximum_days
      || autoRetention < automatic.minimum_retention
      || autoRetention > automatic.maximum_retention
    ) return;

    setBusy("settings");
    setErrorText(null);
    try {
      await apiFetch<RuntimeSettingsResponse>("/api/runtime-settings", auth, {
        method: "PUT",
        body: JSON.stringify({
          automatic_backup: {
            enabled: autoEnabled,
            interval_days: autoIntervalDays,
            retention: autoRetention,
          },
        }),
      });
      setStatusText("Настройки автобэкапа сохранены.");
      await loadBackups();
      onRefresh();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const restoreBackup = async () => {
    if (!selectedBackup) return;

    setBusy("restore");
    setErrorText(null);
    try {
      await apiFetch<JobStartResponse>("/api/system/restore/job", auth, {
        method: "POST",
        body: JSON.stringify({
          backup: selectedBackup.name,
          confirmation,
          apply_routes: applyRoutes
        })
      });
      setStatusText("Откат запущен в фоне. Перед восстановлением будет создан safety-бэкап.");
      setConfirmation("");
      await refreshAll();
      onRefresh();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const downloadBackup = async (backup: SystemBackupItem) => {
    setBusy("download");
    setErrorText(null);
    try {
      await downloadAuthenticatedFile(
        `/api/system/backups/${encodeURIComponent(backup.name)}/download`,
        auth,
        backup.name
      );
      setStatusText("Бэкап скачан в браузер.");
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const deleteBackup = async (backup: SystemBackupItem) => {
    if (!confirm(`Удалить локальный бэкап "${backup.name}"? Это действие нельзя отменить через портал.`)) return;

    setBusy("delete");
    setErrorText(null);
    try {
      await apiFetch(`/api/system/backups/${encodeURIComponent(backup.name)}`, auth, {
        method: "DELETE"
      });
      setStatusText(`Бэкап ${backup.name} удалён.`);
      setConfirmation("");
      await refreshAll();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <motion.div
      className="modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      onClick={onClose}
    >
      <motion.div
        className="backup-modal"
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.18 }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-title backup-modal-title">
          <div>
            <h2>Бэкап и восстановление</h2>
            <div className="panel-subtitle">
              Архивируется пользовательское состояние: data/ и config/. Секреты .env, Docker images и код приложения не попадают в архив.
            </div>
          </div>
          <button type="button" className="icon-button" aria-label="Закрыть бэкапы" title="Закрыть" onClick={onClose}><IconX size={18} /></button>
        </div>

        <div className="backup-meta-grid">
          <div>
            <span>Хранение</span>
            <strong>{payload?.retention ?? "—"} последних</strong>
          </div>
          <div>
            <span>Автобэкап</span>
            <strong>{payload?.automatic_backup?.enabled ? "включён" : "выключен"}</strong>
          </div>
          <div>
            <span>Проверка изменений</span>
            <strong>{payload?.automatic_backup?.interval_days === 1 ? "ежедневно" : `раз в ${payload?.automatic_backup?.interval_days ?? "—"} дн.`}</strong>
          </div>
          <div>
            <span>Метод</span>
            <strong>только при изменениях</strong>
          </div>
        </div>

        {(statusText || errorText || activeJob) && (
          <div className={`backup-status ${errorText ? "bad" : activeJob ? "warn" : "ok"}`}>
            <span>{errorText ? "ошибка" : activeJob ? jobStatusLabel(activeJob.status) : "готово"}</span>
            <strong>
              {errorText || (activeJob ? `${activeJob.title ?? "Задача"}: ${jobSummaryText(activeJob)}` : statusText)}
            </strong>
          </div>
        )}

        <div className="backup-modal-grid">
          <section className="backup-panel">
            <div className="backup-panel-head">
              <div>
                <h3>Локальные бэкапы</h3>
                <p>Список хранится на VM в data/system_backups.</p>
              </div>
              <div className="backup-panel-actions">
                <button className="ghost-button" type="button" onClick={refreshAll} disabled={Boolean(busy)}>
                  Обновить
                </button>
                <button className="primary-button" type="button" onClick={createBackup} disabled={Boolean(activeJob || busy)}>
                  Создать бэкап
                </button>
              </div>
            </div>

            <div className="backup-list">
              {(payload?.backups ?? []).length === 0 && (
                <div className="backup-empty">Бэкапов пока нет. Создай первый архив перед рискованными изменениями.</div>
              )}

              {(payload?.backups ?? []).map((backup) => (
                <button
                  key={backup.name}
                  className={`backup-row ${selectedName === backup.name ? "active" : ""}`}
                  type="button"
                  onClick={() => setSelectedName(backup.name)}
                >
                  <div>
                    <strong>{backup.name}</strong>
                    <span>
                      {formatDate(backup.created_at || backup.mtime)} · {backupTriggerLabel(backup.trigger)} · {formatBytes(backup.size_bytes)}
                    </span>
                  </div>
                  <div className="backup-row-meta">
                    <span>{backup.files_count == null ? "—" : formatRuUnit(backup.files_count, "файл", "файла", "файлов")}</span>
                    <small>data {backup.data_files_count ?? "—"} · config {backup.config_files_count ?? "—"}</small>
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="backup-panel restore-panel">
            <div className="backup-panel-head">
              <div>
                <h3>Откат</h3>
                <p>Перед восстановлением система сохранит копию текущего состояния.</p>
              </div>
              {selectedBackup && (
                <div className="backup-panel-actions">
                  <button className="ghost-button" type="button" onClick={() => downloadBackup(selectedBackup)} disabled={Boolean(busy)}>
                    <IconDownload size={15} /> Скачать ZIP
                  </button>
                  <button className="danger-button backup-delete-button" type="button" onClick={() => deleteBackup(selectedBackup)} disabled={Boolean(activeJob || busy)}>
                    Удалить
                  </button>
                </div>
              )}
            </div>

            {selectedBackup ? (
              <>
                <div className="restore-target-card">
                  <span>Выбранный архив</span>
                  <strong>{selectedBackup.name}</strong>
                  <small>
                    {formatDate(selectedBackup.created_at || selectedBackup.mtime)} · версия {selectedBackup.product_version ?? "—"}
                  </small>
                </div>

                {selectedBackup.warning && <div className="backup-warning">Архив читается с предупреждением: {selectedBackup.warning}</div>}
                {!selectedBackup.restore_supported && <div className="backup-warning">Схема архива не поддерживается этой версией портала.</div>}

                <label className="restore-check">
                  <input
                    type="checkbox"
                    checked={applyRoutes}
                    onChange={(event) => setApplyRoutes(event.target.checked)}
                  />
                  <span>После отката применить маршруты заново</span>
                </label>

                <div className="field">
                  <label>Подтверждение отката</label>
                  <input
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    placeholder="Введи ВОССТАНОВИТЬ"
                  />
                </div>

                <button className="primary-button restore-button" type="button" onClick={restoreBackup} disabled={!restoreReady}>
                  Восстановить выбранный бэкап
                </button>
              </>
            ) : (
              <div className="backup-empty">Выбери архив слева или создай новый бэкап.</div>
            )}

            <div className="footer-note">
              Откат не меняет .env и пароль портала. Архивы можно удалить вручную по SSH из <code>/opt/the333-bgp/data/system_backups</code>.
            </div>
          </section>
        </div>

        {payload?.automatic_backup && (
          <div className="backup-auto-settings">
            <div className="backup-auto-copy">
              <strong>Автоматические бэкапы</strong>
              <small>{autoBackupStatusText}</small>
            </div>
            <button
              className={`small-action-button backup-auto-toggle ${autoEnabled ? "active" : ""}`}
              type="button"
              aria-pressed={autoEnabled}
              disabled={Boolean(busy)}
              onClick={() => setAutoEnabled((enabled) => !enabled)}
            >
              {autoEnabled ? "Выключить" : "Включить"}
            </button>
            <label className="backup-auto-number">
              <input
                aria-label="Каждые, дней"
                type="number"
                min={payload.automatic_backup.minimum_days}
                max={payload.automatic_backup.maximum_days}
                value={autoIntervalDays}
                onChange={(event) => setAutoIntervalDays(Number(event.target.value))}
              />
              <span>Каждые, дней</span>
            </label>
            <label className="backup-auto-number">
              <input
                aria-label="Хранить архивов"
                type="number"
                min={payload.automatic_backup.minimum_retention}
                max={payload.automatic_backup.maximum_retention}
                value={autoRetention}
                onChange={(event) => setAutoRetention(Number(event.target.value))}
              />
              <span>Хранить архивов</span>
            </label>
            <button className="primary-button" type="button" disabled={Boolean(busy) || !autoSettingsValid} onClick={saveBackupSettings}>
              {busy === "settings" ? "Сохраняю..." : "Сохранить"}
            </button>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
