import { DialogPanel } from "../components/ui/DialogPanel";
import { useMemo, useState } from "react";
import { motion } from "motion/react";
import { IconCheck, IconEdit, IconX } from "@tabler/icons-react";
import { type AuthState, apiFetch } from "../api/client";
import { ModulePreview, reviewPayload } from "../components/RouteTasks";
import type { ServiceApplyPreviewResponse, PortalData, SourcePreviewResponse, ManualSourceResponse } from "../types/portal";
import { formatCount, formatDate } from "../lib/format";
import { InfoTip, HelpButton } from "../components/ui/Hints";
import { MetricCard } from "../components/ui/Cards";

function delta(value?: number) {
  return value == null ? "" : " (" + (value > 0 ? "+" : "") + formatCount(value) + ")";
}

function sourceTypeLabel(type: string): string {
  if (type === "url") return "URL";
  if (type === "static") return "Static";
  return type;
}

function sourceTypeClass(type: string): string {
  return `source-type-${type.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
}

function sourceMetaHelp(source: { group?: string; priority?: number; type: string }): string {
  return `Параметры источника:
1. Тип: ${sourceTypeLabel(source.type)};
2. Адреса из всех включённых источников объединяются;
3. Дубли удаляются автоматически;
4. Пересекающиеся CIDR агрегируются перед публикацией.`;
}

function sourceStatusHelp(source: { name: string; enabled: boolean }): string {
  return source.enabled
    ? `Источник включён:
1. ${source.name} участвует в итоговом списке маршрутов;
2. При выключении сначала появится расчёт изменений.`
    : `Источник выключен:
1. ${source.name} не участвует в итоговом списке маршрутов;
2. При включении сначала появится расчёт изменений.`;
}

function localizeSourceDescription(description?: string): string {
  if (!description) return "—";

  return description
    .replace(/^Primary source:\s*/i, "Источник: ")
    .replace(/^Fallback source:\s*/i, "Источник: ")
    .replace(/^Основной источник:\s*/i, "Источник: ")
    .replace(/^Резервный источник:\s*/i, "Источник: ");
}

const MANUAL_UPDATE_HELP = `Ручное обновление:
1. Берёт текущий sources.json;
2. Выполняет предпроверку и safety-check;
3. Сравнивает новый список с текущим;
4. Добавляет/удаляет маршруты в GoBGP;
5. Обновляет последний удачный набор и историю обновлений.`;

export function SourcesPage({
  data,
  auth,
  onRefresh
}: {
  data: PortalData;
  auth: AuthState;
  onRefresh: () => Promise<void>;
}) {
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [sourcePreview, setSourcePreview] = useState<SourcePreviewResponse | null>(null);
  const [sourcePreviewOpen, setSourcePreviewOpen] = useState(false);
  const [manualEditorOpen, setManualEditorOpen] = useState(false);
  const [manualEditorName, setManualEditorName] = useState("manual-extra");
  const [manualEditorText, setManualEditorText] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const sources = data.sources?.sources ?? [];
  const sortedSources = useMemo(
    () => [...sources].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name, "ru")),
    [sources]
  );
  const enabledCount = sources.filter((source) => source.enabled).length;

  const openManualEditor = async (name: string) => {
    try {
      setBusyAction(`manual-open:${name}`);
      setActionStatus(`Загружаю ручной источник ${name}...`);

      const payload = await apiFetch<ManualSourceResponse>(
        `/api/sources/manual/${encodeURIComponent(name)}`,
        auth
      );

      setManualEditorName(name);
      setManualEditorText((payload.manual_entries ?? []).join("\n"));
      setManualEditorOpen(true);
      setActionStatus(`Ручной источник ${name} загружен.`);
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const saveManualEditor = async () => {
    const manualEntries = manualEditorText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    try {
      setBusyAction(`manual-save:${manualEditorName}`);
      setActionStatus(`Сохраняю ручной источник ${manualEditorName}...`);

      await apiFetch(`/api/sources/manual/${encodeURIComponent(manualEditorName)}`, auth, {
        method: "PUT",
        body: JSON.stringify({ manual_entries: manualEntries })
      });

      setManualEditorOpen(false);
      setActionStatus(`Ручной источник сохранён: ${manualEntries.length} строк. Сделайте предпросмотр перед применением.`);
      await onRefresh();
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const [proposal, setProposal] = useState<{ name: string; enabled: boolean; plan: ServiceApplyPreviewResponse } | null>(null);
  const setSourceEnabled = async (name: string, enabled: boolean) => {
    if (busyAction) return;
    setBusyAction("toggle-preview");
    setActionStatus("Считаю изменения маршрутов. Настройки пока не меняются.");
    try {
      const plan = await apiFetch<ServiceApplyPreviewResponse>("/api/sources/toggle-preview", auth, {
        method: "POST", body: JSON.stringify({ name, enabled })
      });
      if (!plan.ok || !plan.change || !plan.preview_id) throw new Error("Не удалось проверить расчёт.");
      setProposal({ name, enabled, plan });
      setActionStatus(null);
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const commitToggle = async () => {
    if (!proposal || busyAction || proposal.plan.blocked_reason) return;
    const { name, enabled, plan } = proposal;
    setBusyAction("toggle-apply");
    try {
      const payload = await apiFetch<{ update: { apply: { advertised_count: number; added: number; deleted: number } } }>(
        "/api/sources/set-enabled-update", auth, {
          method: "POST", body: JSON.stringify({ name, enabled, ...reviewPayload(plan) })
        });
      const apply = payload.update.apply;
      setActionStatus(`Источник ${name} ${enabled ? "включён" : "выключен"}. Опубликовано ${apply.advertised_count}, добавлено ${apply.added}, удалено ${apply.deleted}.`);
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : "Нет подтверждения. Проверьте состояние источника.");
    } finally {
      setProposal(null);
      setBusyAction(null);
      await onRefresh();
    }
  };

  const previewSource = async (name: string) => {
    const actionName = `preview-source:${name}`;

    try {
      setBusyAction(actionName);
      setActionStatus(`Считаю предпросмотр источника ${name}...`);

      const payload = await apiFetch<SourcePreviewResponse>(
        `/api/sources/preview/${encodeURIComponent(name)}`,
        auth
      );

      setSourcePreview(payload);
      setSourcePreviewOpen(true);

      const finalCount = payload.summary?.final_count ?? "—";
      const coverage = payload.coverage;

      setActionStatus(
        payload.ok
          ? `Источник: ${finalCount} сетей. ${coverage ? `Полностью покрыто: ${coverage.exact + coverage.covered}.` : "Охват неизвестен."}`
          : payload.stat?.error ?? "Не удалось проверить источник. Маршруты не изменены."
      );
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const manualUpdate = async () => {
    if (!confirm("Ручное обновление применит текущий sources.json после проверки безопасности. Продолжить?")) {
      setActionStatus("Ручное обновление отменено.");
      return;
    }

    try {
      setBusyAction("manual-update");
      setActionStatus("Ручное обновление запущено...");

      const payload = await apiFetch<Record<string, unknown>>("/update", auth, {
        method: "POST",
        body: JSON.stringify({ allow_large: false })
      });

      const apply = payload.apply as Record<string, unknown> | undefined;
      const count = apply?.advertised_count ?? "—";

      setActionStatus(`Ручное обновление успешно: опубликовано ${count} маршрутов.`);
      await onRefresh();
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const previewFailed = !sourcePreview?.ok;
  const previewWarning = sourcePreview?.safety?.ok === false || Boolean(sourcePreview?.safety?.warnings?.length);

  return (
    <motion.div className="dashboard" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <div className="compact-summary-grid">
        <MetricCard label="Источников маршрутов" value={sources.length} note="data/sources.json" />
        <MetricCard label="Включено" value={enabledCount} note="Активные источники" tone="ok" />
        <MetricCard label="URL-источники" value={sources.filter((source) => source.type === "url").length} note="Готовые списки" tone="blue" />
        <MetricCard label="Ручные" value={sources.filter((source) => source.type === "static").length} note="IP, CIDR, домены" />
      </div>

      <div className="panel-card compact-panel source-actions-panel">
        <div className="panel-title source-actions-title">
          <div>
            <h2>Управление источниками маршрутов</h2>
            <div className="panel-subtitle">
              Включённые источники автоматически объединяются, дедуплицируются, агрегируются и публикуются в GoBGP.
            </div>
          </div>

          <div className="source-actions-toolbar">
            <HelpButton
              className="primary-button source-manual-update-button"
              disabled={busyAction === "manual-update"}
              onClick={manualUpdate}
              helpLabel="Что делает ручное обновление"
              helpText={MANUAL_UPDATE_HELP}
            >
              Обновить вручную
            </HelpButton>
          </div>
        </div>

        {actionStatus && (
          <div className="action-status-box">
            {busyAction ? "⏳ " : "ℹ️ "}
            {actionStatus}
          </div>
        )}

      </div>

      <div className="panel-card compact-panel">
        <div className="panel-title">
          <h2>Источники маршрутов</h2>
          <span className="pill">{enabledCount}/{sources.length} включено</span>
        </div>

        <div className="sources-card-grid">
          {sortedSources.map((source) => {
            const manualCount = source.manual_entries?.length ?? 0;
            const staticCount = source.prefixes?.length ?? 0;
            const value = source.url ?? `${staticCount} CIDR · ${manualCount} ручных строк`;
            const freshness = data.sources?.freshness?.[source.name];
            const trend = data.sources?.trends?.[source.name];

            return (
              <article className={`source-card ${source.enabled ? "selected enabled" : ""}`} key={source.name}>
                <div className="source-card-main">
                  <div className="source-card-title-row">
                    <div>
                      <div className="table-main">{source.name}</div>
                      <div className="table-sub">{localizeSourceDescription(source.description)}</div>
                    </div>
                  </div>
                  <div className="source-meta-row">
                    <InfoTip
                      className="source-badge-tip"
                      label={`${source.enabled ? "Включён" : "Выключен"}: ${source.name}`}
                      text={sourceStatusHelp(source)}
                    >
                      <span className={`source-meta-pill status ${source.enabled ? "enabled" : "disabled"}`}>
                        {source.enabled ? <IconCheck size={13} stroke={2.2} /> : <IconX size={13} stroke={2.2} />}
                        <span>{source.enabled ? "включён" : "выключен"}</span>
                      </span>
                    </InfoTip>
                    <span className={`source-meta-pill type ${sourceTypeClass(source.type)}`}>
                      {sourceTypeLabel(source.type)}
                    </span>
                    <InfoTip
                      className="source-badge-tip"
                      label={`Как обрабатывается источник ${source.name}`}
                      text={sourceMetaHelp(source)}
                    />
                  </div>
                </div>

                <div className="source-card-value" title={value}>
                  <span>Значение</span>
                  <div className="source-value-stack">
                    <div className="mono-cell scroll-drag-x">{value}</div>
                    {source.type === "url" && <div className="source-observation">
                      {freshness ? <><span>Загружен: {formatDate(freshness.fetched_at)}</span>
                        <span>Без изменений с {formatDate(freshness.unchanged_since)}</span>
                        {freshness.last_modified && <span>По данным источника: {formatDate(freshness.last_modified)}</span>}</>
                        : "Нет данных об успешной загрузке"}
                    </div>}
                    {trend && (
                      <details className="route-comparison">
                        <summary>{trend.cached ? "В публикации есть данные из кэша"
                          : trend.uncovered ? "Без покрытия: " + formatCount(trend.uncovered) + " IPv4"
                          : "Охват: " + formatCount(trend.coverage) + " IPv4" + delta(trend.coverage_delta)}</summary>
                        <span>Публикация: {formatDate(trend.at)}</span>
                        <span>Принято сетей: {formatCount(trend.accepted)}{delta(trend.accepted_delta)}</span>
                        <span>Адресов в источнике: {formatCount(trend.coverage)}{delta(trend.coverage_delta)}</span>
                        {trend.previous_at ? <>
                          <span>Сравнение с {formatDate(trend.previous_at)}</span>
                          <span>Выбыло из источника: {formatCount(trend.removed ?? 0)} IPv4. Из них потеряли покрытие в публикации: {formatCount(trend.uncovered ?? 0)}.</span>
                          {trend.streak >= 2 && <strong>Потери покрытия подряд: {trend.streak}</strong>}
                        </> : <span>Для сравнения нужны две публикации без кэша с одинаковыми настройками источника.</span>}
                      </details>
                    )}
                  </div>
                </div>

                <div className="source-card-actions">
                  {source.type === "static" && (
                    <button
                      className="source-card-button"
                      type="button"
                      disabled={busyAction === `manual-open:${source.name}`}
                      onClick={() => openManualEditor(source.name)}
                    >
                      <IconEdit size={14} stroke={2.1} />
                      Редактировать
                    </button>
                  )}
                  <HelpButton
                    className="source-card-button source-preview-button"
                    disabled={busyAction === `preview-source:${source.name}`}
                    onClick={() => previewSource(source.name)}
                    helpLabel={`Предпросмотр источника ${source.name}`}
                    helpText={`Предпросмотр источника маршрутов:
1. Считает только этот источник;
2. Показывает точные совпадения, полное и частичное покрытие;
3. Для итоговых изменений учитываются также остальные источники, модули, Community и исключения;
4. НЕ меняет GoBGP RIB и НЕ применяет маршруты.`}
                  >
                    Предпросмотр
                  </HelpButton>
                  <HelpButton
                    className={`source-card-button source-toggle-button ${source.enabled ? "enabled" : ""}`}
                    disabled={!!busyAction}
                    onClick={() => setSourceEnabled(source.name, !source.enabled)}
                    helpLabel={source.enabled ? `Выключить источник ${source.name}` : `Включить источник ${source.name}`}
                    helpText="Показать расчёт для всего набора с этим изменением. Настройки и маршруты изменятся только после подтверждения."
                  >
                    {source.enabled ? "Выключить" : "Включить"}
                  </HelpButton>
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {proposal && (
        <DialogPanel className="source-preview-modal" label="Изменение источника">
          <div className="panel-title"><h2>{proposal.enabled ? "Включить" : "Выключить"} {proposal.name}?</h2></div>
          <ModulePreview preview={proposal.plan} />
          <div className="timezone-actions">
            <button type="button" className="ghost-button" disabled={!!busyAction} onClick={() => setProposal(null)}>Отмена</button>
            <button type="button" className="primary-button" disabled={!!busyAction || !!proposal.plan.blocked_reason} onClick={() => void commitToggle()}>
              {busyAction ? "Применяю..." : proposal.plan.change?.requires_approval ? "Подтвердить большое изменение" : "Подтвердить и применить"}
            </button>
          </div>
        </DialogPanel>
      )}

      {sourcePreviewOpen && sourcePreview && (
        <DialogPanel className="source-preview-modal" label={`Предпросмотр ${sourcePreview.source?.name ?? "источника"}`}>
          <div className="panel-title">
            <div>
              <h2>Предпросмотр источника</h2>
              <div className="panel-subtitle">
                {sourcePreview.source?.name ?? "—"} · без применения маршрутов
              </div>
            </div>
            <button
              className="icon-button"
              type="button"
              onClick={() => setSourcePreviewOpen(false)}
              aria-label="Закрыть предпросмотр"
            >
              <IconX size={17} stroke={2.2} />
            </button>
          </div>

          <div className="source-preview-modal-status">
            <span className={`pill ${previewFailed ? "bad" : previewWarning ? "warn" : "ok"}`}>
              {previewFailed ? "сбор не завершён" : sourcePreview.stat?.stale ? "из кэша" : previewWarning ? "требует проверки" : sourcePreview.source?.enabled ? "источник включён" : "источник выключен"}
            </span>
            <span>{previewFailed ? "Данные неполные. Маршруты не изменены." : !sourcePreview.coverage ? "Охват не рассчитан." :
              sourcePreview.coverage.partial + sourcePreview.coverage.outside === 0 && (sourcePreview.summary?.final_count ?? 0) > 0
                ? "Все сети источника уже покрыты опубликованными маршрутами."
                : "Сравнение с опубликованными сетями. Итог зависит от агрегации, исключений и других источников."}</span>
          </div>

          <div className="preflight-mini-grid source-preview-modal-grid">
            <div>
              <span>До агрегации</span>
              <strong>{sourcePreview.summary?.unique_before_aggregation ?? "—"}</strong>
            </div>
            <div>
              <span>После агрегации</span>
              <strong>{sourcePreview.summary?.final_count ?? "—"}</strong>
            </div>
            <div><span>Точное совпадение</span><strong>{sourcePreview.coverage?.exact ?? "—"}</strong></div>
            <div><span>Покрыто другими сетями</span><strong>{sourcePreview.coverage?.covered ?? "—"}</strong></div>
            <div><span>Частично покрыто</span><strong>{sourcePreview.coverage?.partial ?? "—"}</strong></div>
            <div><span>Без покрытия</span><strong>{sourcePreview.coverage?.outside ?? "—"}</strong></div>
          </div>

          {sourcePreview.safety?.warnings && sourcePreview.safety.warnings.length > 0 && (
            <div className="source-preview-warning">
              {sourcePreview.safety.warnings.map((warning) => (
                <div key={warning}>{warning}</div>
              ))}
            </div>
          )}

          <div className="timezone-actions">
            {sourcePreview.source?.name && !sourcePreview.source.enabled && (
              <button
                className="primary-button"
                type="button"
                disabled={previewFailed || busyAction === `enable:${sourcePreview.source.name}`}
                onClick={async () => {
                  const name = sourcePreview.source?.name;
                  if (!name) return;
                  setSourcePreviewOpen(false);
                  await setSourceEnabled(name, true);
                }}
              >
                Рассчитать включение
              </button>
            )}
            <button
              className="ghost-button"
              type="button"
              onClick={() => setSourcePreviewOpen(false)}
            >
              Понятно
            </button>
          </div>
        </DialogPanel>
      )}

      {manualEditorOpen && (
        <DialogPanel className="manual-source-modal" label={`Редактирование ${manualEditorName}`}>
          <div className="panel-title">
            <div>
              <h2>Ручной источник</h2>
              <div className="panel-subtitle">{manualEditorName}</div>
            </div>
            <button
              className="icon-button"
              type="button"
              onClick={() => setManualEditorOpen(false)}
              aria-label="Закрыть редактор"
            >
              <IconX size={17} stroke={2.2} />
            </button>
          </div>

          <div className="manual-source-help">
            По одной строке: IPv4, CIDR или домен. Домены будут преобразованы в IPv4 `/32` через DNS при предпросмотре и обновлении.
          </div>

          <textarea
            className="manual-source-textarea"
            value={manualEditorText}
            onChange={(event) => setManualEditorText(event.target.value)}
            spellCheck={false}
            placeholder={"example.com\napi.example.com\n203.0.113.10\n198.51.100.0/24"}
          />

          <div className="timezone-actions">
            <button
              className="primary-button"
              type="button"
              disabled={busyAction === `manual-save:${manualEditorName}`}
              onClick={saveManualEditor}
            >
              Сохранить
            </button>
            <button
              className="ghost-button"
              type="button"
              onClick={() => setManualEditorOpen(false)}
            >
              Отмена
            </button>
          </div>
        </DialogPanel>
      )}
    </motion.div>
  );
}
