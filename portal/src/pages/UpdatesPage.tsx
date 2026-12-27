import { useEffect, useState } from "react";
import { motion } from "motion/react";
import type { AuthState } from "../api/client";
import { StorageMaintenance } from "../components/StorageMaintenance";
import type { ProductUpdatesResponse, ProductUpdateVersion } from "../components/useProductUpdates";
import {
  PRODUCT_VERSION,
  UPDATE_VERSIONS,
  formatProductVersion,
  compareProductVersions,
  currentUpdateVersions,
} from "../lib/updates";

export function UpdatesPage({ auth, updates, checking, error, onRefresh, onStart }: {
  auth: AuthState;
  updates: ProductUpdatesResponse | null;
  checking: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onStart: (channel: string, version: string) => Promise<void>;
}) {
  const [selectedVersionId, setSelectedVersionId] = useState(PRODUCT_VERSION);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fallbackVersions = UPDATE_VERSIONS as ProductUpdateVersion[];
  const versions = currentUpdateVersions(updates?.versions?.length ? updates.versions : fallbackVersions, updates?.latest);
  const selectedVersion = versions.find((version) => version.version === selectedVersionId)
    ?? versions.find((version) => version.channel === updates?.current_channel)
    ?? versions[0];
  const currentVersion = updates?.current_version ?? PRODUCT_VERSION;
  const currentChannel = updates?.current_channel ?? "beta";
  const updateStateKnown = updates !== null;
  const updateEnabled = updates?.update_enabled === true;
  const selectedIsNewer = selectedVersion
    ? compareProductVersions(selectedVersion.version, currentVersion) > 0
    : false;
  const availableUpdate = versions.some((version) => compareProductVersions(version.version, currentVersion) > 0);
  const manifestAvailable = Boolean(updates?.manifest_url && !updates?.manifest_unavailable);
  const updateStatusLabel = !updateStateKnown
    ? "проверяю"
    : !manifestAvailable
      ? "проверка недоступна"
      : !updateEnabled
        ? "обновление отключено"
        : availableUpdate
          ? "доступно обновление"
          : "актуальная версия";

  useEffect(() => {
    if (!updates) return;
    const available = currentUpdateVersions(updates.versions ?? [], updates.latest);
    setSelectedVersionId((current) => {
      if (available.some((version) => version.version === current)) return current;
      return available.find((version) => version.channel === updates.current_channel)?.version
        ?? available[0]?.version ?? PRODUCT_VERSION;
    });
    setStatusText(null);
  }, [updates]);

  const updateMessage = checking ? "Проверяю доступные обновления..." : error ?? statusText ?? (
    updates?.manifest_unavailable
      ? updates.notice ?? "Список обновлений временно недоступен."
      : updates?.ok
        ? availableUpdate
          ? "Найдена новая версия. Выбери её в списке для просмотра changelog или обновления."
          : "Установлена актуальная доступная версия. Обновление не требуется."
        : updates ? `Список обновлений недоступен: ${updates.error ?? "ошибка"}` : null
  );

  const startProductUpdate = async () => {
    if (!selectedVersion) return;

    setBusy(true);
    setStatusText("Запускаю обновление проекта...");

    try {
      await onStart(selectedVersion.channel ?? "stable", selectedVersion.version);
      setStatusText(null);
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div className="dashboard updates-page" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <section className="panel-card compact-panel updates-hero">
        <div>
          <h2>Версия портала</h2>
          <p>
            Перед обновлением портал делает резервную копию, подготавливает контейнеры новой версии и проверяет готовность сервиса.
          </p>
        </div>
        <div className="updates-current-card">
          <strong>{formatProductVersion(currentVersion, currentChannel)}</strong>
          <small>
            {!updateStateKnown
              ? "подключаю проверку обновлений..."
              : manifestAvailable
                ? "проверка обновлений подключена"
                : "проверка обновлений недоступна"}
          </small>
        </div>
      </section>

      {updateMessage && <div role="status" className="action-status-box">{updateMessage}</div>}

      <div className="updates-grid">
        <section className="panel-card compact-panel">
          <div className="panel-title">
            <div>
              <h2>Доступные версии</h2>
              <div className="panel-subtitle">
                Stable — обычные обновления. Beta — ранний доступ. Здесь показана последняя версия каждого канала; предыдущие выпуски доступны на GitHub. Восстановление выполняется из бэкапа.
              </div>
            </div>
            <span className={`pill ${!updateStateKnown ? "" : manifestAvailable && updateEnabled && !availableUpdate ? "ok" : "warn"}`}>
              {updateStatusLabel}
            </span>
          </div>

          <div className="updates-version-list">
            {versions.map((version) => (
              <label className={`updates-version-row ${selectedVersionId === version.version ? "active" : ""}`} key={version.version}>
                <input
                  checked={selectedVersionId === version.version}
                  name="portal-version"
                  type="radio"
                  onChange={() => setSelectedVersionId(version.version)}
                />
                <span>
                  <strong>{version.title ?? formatProductVersion(version.version, version.channel)}</strong>
                  <small>{[version.date, version.status].filter(Boolean).join(" · ")}</small>
                </span>
                <em className={`pill tiny ${version.channel === "beta" ? "warn" : "ok"}`}>
                  {version.channel}
                </em>
              </label>
            ))}
          </div>

          <div className="timezone-actions updates-actions">
            <button className="ghost-button" type="button" disabled={busy || checking} onClick={() => void onRefresh()}>
              Проверить обновления
            </button>
            <button className="primary-button" type="button" disabled={busy || checking || !manifestAvailable || !updateEnabled || !selectedVersion || !selectedIsNewer} onClick={startProductUpdate}>
              {selectedIsNewer
                ? "Обновить выбранную версию"
                : selectedVersion?.version === currentVersion
                  ? "Обновление не требуется"
                  : "Установлена более новая версия"}
            </button>
          </div>
          {updateStateKnown && !updateEnabled && (
            <div className="panel-subtitle updates-disabled-note">
              Обновление из портала выключено в настройках сервера. На VM можно обновиться командой:
              <code> /opt/the333-bgp/scripts/the333bgp.sh update</code>
            </div>
          )}
        </section>

        <section className="panel-card compact-panel">
          <div className="panel-title">
            <div>
              <h2>Что изменилось</h2>
              <div className="panel-subtitle">{selectedVersion?.title ?? "Версия не выбрана"}</div>
            </div>
            <span className={`pill ${selectedVersion?.channel === "beta" ? "warn" : "ok"}`}>
              {selectedVersion?.channel ?? "—"}
            </span>
          </div>

          <div className="updates-changelog">
            {(selectedVersion?.changelog ?? []).map((item) => (
              <div className="updates-changelog-row" key={item}>
                <span />
                <p>{item}</p>
              </div>
            ))}
          </div>

        </section>
      </div>
      <StorageMaintenance auth={auth} busy={busy} onBusy={setBusy} enabled={updateEnabled} />
    </motion.div>
  );
}
