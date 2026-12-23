import { DialogPanel } from "../components/ui/DialogPanel";
import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import type { JobStartResponse } from "../components/useModuleJobs";
import { IconCopy, IconX } from "@tabler/icons-react";
import { type AuthState, apiFetch } from "../api/client";
import { buildMikroTikCommunityFilterCommands, isLargeCommunity, isRouterOsObjectName } from "../components/mikrotikAssistantLogic";
import type { CommunityProfile, CommunityProfileStat, CommunitiesResponse } from "../types/portal";
import { formatRuUnit, routeCountLabel } from "../lib/format";
import { HelpButton, IssueBadge } from "../components/ui/Hints";
import { MetricCard } from "../components/ui/Cards";
import { serviceCategoryLabel } from "../lib/serviceCatalog";

const COMMUNITY_PREVIEW_HELP = `Предпросмотр Community:
1. Считает базовые источники и модули сервисов;
2. Добавляет маршруты включённых профилей с Large Community;
3. Показывает сколько маршрутов получит дополнительные теги;
4. НЕ меняет GoBGP RIB.`;

const COMMUNITY_APPLY_HELP = `Применить Community-профили:
1. Запускает общий backend update;
2. Пересчитывает маршруты и профильные Large Community;
3. Переанонсирует только маршруты с изменёнными тегами;
4. MikroTik получает изменения через BGP.`;

function makeCommunityDraft(defaultCommunity?: string, count = 0): CommunityProfile {
  const asn = String(defaultCommunity ?? "64512:500").split(":")[0] || "64512";
  const suffix = 600 + count * 10;

  return {
    id: `profile-${suffix}`,
    title: `Профиль ${suffix}`,
    description: "",
    community: `${asn}:${suffix}:1`,
    enabled: false,
    sources: [],
    services: [],
  };
}

function communityProfileSummary(profile: CommunityProfile, stat?: CommunityProfileStat): string {
  const sourceCount = profile.sources.length;
  const serviceCount = profile.services.length;
  const routeCount = stat?.unique_before_aggregation ?? 0;

  return `${formatRuUnit(sourceCount, "источник", "источника", "источников")} · ${formatRuUnit(serviceCount, "модуль", "модуля", "модулей")} · ${routeCountLabel(routeCount)}`;
}

export function CommunitiesPage({ auth, onRefresh }: { auth: AuthState; onRefresh: () => Promise<void> }) {
  const [data, setData] = useState<CommunitiesResponse | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<CommunityProfile | null>(null);
  const [mikrotikProfileId, setMikrotikProfileId] = useState("");
  const [mikrotikConnectionName, setMikrotikConnectionName] = useState("the333-bgp");
  const [communityCopyStatus, setCommunityCopyStatus] = useState<string | null>(null);

  const profiles = data?.config?.profiles ?? [];
  const sourceCatalog = data?.catalog?.sources ?? [];
  const serviceCatalog = data?.catalog?.services ?? [];
  const planProfiles = data?.plan?.profiles ?? [];
  const defaultCommunityValue = String(data?.default_community ?? "—");
  const communityExample = profiles.find((profile) => profile.id === mikrotikProfileId)
    ?? profiles.find((profile) => profile.enabled)
    ?? profiles[0]
    ?? makeCommunityDraft(data?.default_community, 0);
  const validConnection = isRouterOsObjectName(mikrotikConnectionName);
  const commandIssue = !profiles.length ? "Сначала добавьте профиль."
    : !communityExample.enabled ? "Выберите включённый профиль."
    : typeof communityExample.community !== "string" || !isLargeCommunity(communityExample.community)
      ? "Исправьте Large Community в профиле. Нужны три числа через двоеточие."
    : !validConnection ? "Укажите точное имя подключения: от 1 до 64 латинских букв, цифр или знаков . _ -."
    : null;
  const communityMikroTikCommands = commandIssue ? null : buildMikroTikCommunityFilterCommands({
    community: communityExample.community.trim(),
    connectionName: mikrotikConnectionName,
    profileId: communityExample.id,
  });
  useEffect(() => setCommunityCopyStatus(null), [communityMikroTikCommands]);

  const profileStatById = useMemo(() => {
    const result = new Map<string, CommunityProfileStat>();

    for (const stat of planProfiles) {
      if (stat.id) result.set(stat.id, stat);
    }

    return result;
  }, [planProfiles]);

  const loadCommunities = useCallback(async () => {
    const payload = await apiFetch<CommunitiesResponse>("/api/communities", auth);
    setData(payload);
  }, [auth]);

  useEffect(() => {
    void loadCommunities().catch((error) => {
      setActionStatus(error instanceof Error ? error.message : String(error));
    });
  }, [loadCommunities]);

  const saveProfiles = async (nextProfiles: CommunityProfile[]) => {
    setBusyAction("save");
    setActionStatus("Сохраняю Community-профили...");

    try {
      const payload = await apiFetch<CommunitiesResponse>("/api/communities", auth, {
        method: "PUT",
        body: JSON.stringify({
          config: {
            version: data?.config?.version ?? 1,
            profiles: nextProfiles,
          },
        }),
      });

      setData(payload);
      setActionStatus("Community-профили сохранены. Для публикации изменений запусти применение маршрутов.");
      setEditorOpen(false);
      setDraft(null);
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const saveDraft = async () => {
    if (!draft) return;

    const normalizedDraft: CommunityProfile = {
      ...draft,
      id: draft.id.trim().toLowerCase(),
      title: draft.title.trim(),
      community: draft.community.trim(),
      description: draft.description?.trim() ?? "",
      sources: [...new Set(draft.sources)].sort(),
      services: [...new Set(draft.services)].sort(),
    };

    const exists = profiles.some((profile) => profile.id === normalizedDraft.id);
    const nextProfiles = exists
      ? profiles.map((profile) => profile.id === normalizedDraft.id ? normalizedDraft : profile)
      : [...profiles, normalizedDraft];

    await saveProfiles(nextProfiles);
  };

  const deleteDraft = async () => {
    if (!draft) return;

    await saveProfiles(profiles.filter((profile) => profile.id !== draft.id));
  };

  const toggleProfile = async (profile: CommunityProfile) => {
    const action = `toggle:${profile.id}`;
    setBusyAction(action);
    setActionStatus(`${profile.enabled ? "Выключаю" : "Включаю"} профиль ${profile.title}...`);

    try {
      const payload = await apiFetch<CommunitiesResponse>("/api/communities/set-enabled", auth, {
        method: "POST",
        body: JSON.stringify({ id: profile.id, enabled: !profile.enabled }),
      });

      setData(payload);
      setActionStatus("Состояние профиля сохранено. Для публикации изменений запусти применение маршрутов.");
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const previewCommunities = async () => {
    setBusyAction("preview");
    setActionStatus("Считаю Community-профили...");

    try {
      const payload = await apiFetch<CommunitiesResponse>("/api/communities/preview", auth, {
        method: "POST",
      });

      setData(payload);
      setActionStatus("Предпросмотр готов. GoBGP RIB не менялся.");
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const applyCommunities = async () => {
    setBusyAction("apply");
    setActionStatus("Запускаю применение маршрутов с Community...");

    try {
      const payload = await apiFetch<JobStartResponse>("/api/update/job", auth, {
        method: "POST",
        body: JSON.stringify({ allow_large: false }),
      });

      await Promise.all([loadCommunities(), onRefresh()]);
      setActionStatus(
        payload.deduplicated
          ? "Применение уже выполняется в фоне."
          : "Применение запущено в фоне. Статус смотри в «Модули сервисов» → «Центр задач»."
      );
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const openEditor = (profile?: CommunityProfile) => {
    setDraft(profile ? { ...profile, sources: [...profile.sources], services: [...profile.services] } : makeCommunityDraft(data?.default_community, profiles.length));
    setEditorOpen(true);
  };

  const copyCommunityMikroTikCommands = async () => {
    if (!communityMikroTikCommands) return;
    try {
      await navigator.clipboard.writeText(communityMikroTikCommands);
      setCommunityCopyStatus("Команды скопированы.");
    } catch (error) {
      setCommunityCopyStatus(error instanceof Error ? error.message : "Не удалось скопировать команды");
    }
  };

  const toggleDraftListValue = (key: "sources" | "services", value: string) => {
    setDraft((current) => {
      if (!current) return current;

      const existing = new Set(current[key]);

      if (existing.has(value)) {
        existing.delete(value);
      } else {
        existing.add(value);
      }

      return {
        ...current,
        [key]: [...existing].sort(),
      };
    });
  };

  return (
    <motion.div className="dashboard communities-page" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <div className="compact-summary-grid">
        <MetricCard label="Профилей" value={profiles.length} note="community profiles" />
        <MetricCard label="Включено" value={`${data?.plan?.enabled_count ?? 0}/${profiles.length}`} note="участвуют в update" tone="ok" />
        <MetricCard label="Маршрутов с тегами" value={data?.plan?.tagged_count ?? "—"} note="дополнительные community" tone="blue" />
        <MetricCard label="Итог маршрутов" value={data?.plan?.final_count ?? "—"} note="после агрегации" />
      </div>

      <div className="panel-card compact-panel community-hero-panel">
        <div className="panel-title source-actions-title">
          <div>
            <h2>Профили BGP Community</h2>
            <div className="panel-subtitle">
              Профиль помечает выбранные источники и модули сервисов отдельной BGP-меткой. По этой метке клиент MikroTik сможет получать нужный набор маршрутов.
            </div>
          </div>
          <span className="pill">default {data?.default_community ?? "—"}</span>
          <div className="source-actions-toolbar">
            <HelpButton
              className="ghost-button"
              disabled={busyAction === "preview"}
              onClick={previewCommunities}
              helpLabel="Что делает предпросмотр Community"
              helpText={COMMUNITY_PREVIEW_HELP}
            >
              Предпросмотр Community
            </HelpButton>
            <HelpButton
              className="primary-button"
              disabled={busyAction === "apply"}
              onClick={applyCommunities}
              helpLabel="Что делает применение Community"
              helpText={COMMUNITY_APPLY_HELP}
            >
              Применить маршруты
            </HelpButton>
            <button className="ghost-button" type="button" onClick={() => openEditor()}>
              Добавить профиль
            </button>
          </div>
        </div>

        <div className="community-principles">
          <div>
            <span>Default</span>
            <strong>{data?.default_community ?? "—"}</strong>
            <small>остаётся на каждом опубликованном маршруте</small>
          </div>
          <div>
            <span>Large Community</span>
            <strong>{data?.plan?.tagged_count ?? "—"}</strong>
            <small>маршрутов получают дополнительные BGP-метки</small>
          </div>
          <div>
            <span>Агрегация</span>
            <strong>{data?.plan?.aggregate ? "по тегам" : "выключена"}</strong>
            <small>маршруты с разными тегами не склеиваются</small>
          </div>
        </div>

        <div className="community-quick-guide" aria-label="Как настроить Community">
          <div>
            <span>1</span>
            <strong>Нажми «Добавить профиль»</strong>
            <small>дай профилю понятное имя и номер метки</small>
          </div>
          <div>
            <span>2</span>
            <strong>Выбери состав</strong>
            <small>отметь источники и модули сервисов для этого набора</small>
          </div>
          <div>
            <span>3</span>
            <strong>Проверь и примени</strong>
            <small>предпросмотр покажет результат до изменения GoBGP</small>
          </div>
        </div>
      </div>

      {actionStatus && (
        <div className="action-status-box">
          {busyAction ? "⏳ " : "ℹ️ "}
          {actionStatus}
        </div>
      )}

      <div className="community-profile-grid">
        {profiles.map((profile) => {
          const stat = profileStatById.get(profile.id);
          const errors = stat?.errors ?? [];

          return (
            <article className={`panel-card compact-panel community-profile-card ${profile.enabled ? "enabled" : "disabled"}`} key={profile.id}>
              <div className="community-profile-head">
                <div>
                  <h2>{profile.title}</h2>
                  <div className="panel-subtitle">{profile.id}</div>
                </div>
                <span className={`service-power-badge ${profile.enabled ? "enabled ok" : "disabled"}`}>
                  {profile.enabled ? "Вкл" : "Выкл"}
                </span>
              </div>

              <div className="community-value-row">
                <span>Community</span>
                <strong>{profile.community}</strong>
              </div>

              <p className="community-description">{profile.description || "Описание профиля не задано."}</p>

              <div className="service-meta-row community-meta-row">
                <span className="pill tiny">{formatRuUnit(profile.sources.length, "источник", "источника", "источников")}</span>
                <span className="pill tiny">{formatRuUnit(profile.services.length, "модуль", "модуля", "модулей")}</span>
                <span className="pill tiny">{routeCountLabel(stat?.unique_before_aggregation ?? null)}</span>
                {errors.length > 0 && (
                  <IssueBadge tone="bad" count={errors.length} label="Ошибки профиля" text={errors.join("\n")} />
                )}
              </div>

              <div className="community-profile-summary">{communityProfileSummary(profile, stat)}</div>

              <div className="service-card-actions community-profile-actions">
                <button className="ghost-button" type="button" onClick={() => openEditor(profile)}>
                  Параметры
                </button>
                <button
                  className={profile.enabled ? "ghost-button" : "primary-button"}
                  disabled={busyAction === `toggle:${profile.id}`}
                  type="button"
                  onClick={() => toggleProfile(profile)}
                >
                  {profile.enabled ? "Выключить" : "Включить"}
                </button>
              </div>
            </article>
          );
        })}

        {!profiles.length && (
          <div className="route-empty-state community-empty-state">
            Community-профилей пока нет.
          </div>
        )}
      </div>

      <section className="panel-card compact-panel community-mikrotik-panel">
        <div className="panel-title">
          <div>
            <h2>Как MikroTik выбирает нужный Community</h2>
            <div className="panel-subtitle">
              Community не создаёт отдельный IP или порт. MikroTik подключается к тому же BGP-соседу, а нужный набор маршрутов выбирается входящим фильтром по BGP Large Community.
            </div>
          </div>
          <span className="pill">default {defaultCommunityValue}</span>
        </div>

        <div className="community-mikrotik-grid">
          <div>
            <span>BGP peer</span>
            <strong>тот же, что во вкладке «Для MikroTik»</strong>
            <small>IP сервиса, ASN сервиса и ASN MikroTik не меняются между профилями.</small>
          </div>
          <div>
            <span>Large Community</span>
            <strong>{profiles.length ? communityExample.community : "—"}</strong>
            <small>формат: ASN/namespace : номер профиля : метка. Последний «:1» — часть Large Community, не порт.</small>
          </div>
          <div>
            <span>Что менять на MikroTik</span>
            <strong>Routing → BGP → Connections → {validConnection ? mikrotikConnectionName : "…"}</strong>
            <small>поле Input Filter (`input.filter`) переключается на отдельную цепочку выбранного профиля.</small>
          </div>
        </div>

        <div className="community-mikrotik-profile-list">
          {profiles.map((profile) => {
            const stat = profileStatById.get(profile.id);

            return (
              <div className="community-mikrotik-row" key={profile.id}>
                <div>
                  <strong>{profile.title}</strong>
                  <small>
                    {profile.enabled ? "включён" : "выключен"} · {routeCountLabel(stat?.unique_before_aggregation ?? null)} · {profile.id}
                  </small>
                </div>
                <code>{profile.community}</code>
                <small>На MikroTik используй это значение в правиле входящего BGP-фильтра.</small>
              </div>
            );
          })}
        </div>

        <div className="community-mikrotik-actions">
          <label className="field">
            <span>Профиль для MikroTik</span>
            <select
              className="select-input"
              value={communityExample.id}
              disabled={!profiles.length}
              onChange={(event) => setMikrotikProfileId(event.target.value)}
            >
              {profiles.length > 0 ? profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>{profile.title} · {profile.community}</option>
              )) : <option value={communityExample.id}>Сначала добавь профиль</option>}
            </select>
          </label>
          <label className="field">
            <span>Имя BGP connection</span>
            <input
              value={mikrotikConnectionName}
              aria-invalid={!validConnection}
              onChange={(event) => setMikrotikConnectionName(event.target.value)}
              placeholder="the333-bgp"
            />
            <small>Точное значение поля `name` из `/routing/bgp/connection/print`.</small>
          </label>
          <button className="small-action-button" type="button" disabled={!communityMikroTikCommands} onClick={copyCommunityMikroTikCommands}>
            <IconCopy size={15} stroke={2.2} />
            Скопировать команды
          </button>
        </div>
        {commandIssue && <div className="warn" role="status">{commandIssue}</div>}
        {communityMikroTikCommands && communityCopyStatus && <div className="route-copy-status">{communityCopyStatus}</div>}

        <div className="mikrotik-risk-warning">
          <strong>Перед применением</strong>
          <span>Сохраните резервную копию RouterOS и включите Safe Mode. Сверьте имя подключения и базовую цепочку <code>the333-bgp-in</code>: в ней остаются правила защиты и шлюз. Фильтр пропустит в эту цепочку только IPv4-маршруты выбранного Large Community, остальные отклонит. Команда <code>session reset</code> перезапустит BGP-сессию. После подключения проверьте число принятых маршрутов.</span>
        </div>

        {communityMikroTikCommands && <pre className="code-box community-mikrotik-code"><code>{communityMikroTikCommands}</code></pre>}
      </section>

      {editorOpen && draft && (
        <DialogPanel className="community-editor-modal" label="Редактор Community-профиля">
          <div className="panel-title">
            <div>
              <h2>{profiles.some((profile) => profile.id === draft.id) ? "Параметры профиля" : "Новый профиль"}</h2>
              <div className="panel-subtitle">
                Выбери источники и модули сервисов, которые получат этот community.
              </div>
            </div>
            <button className="icon-button" type="button" onClick={() => setEditorOpen(false)} aria-label="Закрыть редактор">
              <IconX size={17} stroke={2.2} />
            </button>
          </div>

          <div className="community-editor-grid">
            <label className="field">
              <span>ID</span>
              <input value={draft.id} onChange={(event) => setDraft({ ...draft, id: event.target.value })} />
            </label>
            <label className="field">
              <span>Название</span>
              <input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            </label>
            <label className="field">
              <span>BGP-метка</span>
              <input
                placeholder="64512:530:1"
                value={draft.community}
                onChange={(event) => setDraft({ ...draft, community: event.target.value })}
              />
            </label>
            <label className="field community-enabled-field">
              <span>Состояние</span>
              <button
                className={`service-auto-toggle small-action-button ${draft.enabled ? "active" : ""}`}
                type="button"
                onClick={() => setDraft({ ...draft, enabled: !draft.enabled })}
              >
                {draft.enabled ? "Включён" : "Выключен"}
              </button>
            </label>
          </div>

          <label className="field">
            <span>Описание</span>
            <textarea
              value={draft.description ?? ""}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              rows={3}
            />
          </label>

          <div className="community-selector-grid">
            <div className="community-selector-panel">
              <h3>Источники маршрутов</h3>
              <div className="community-selector-list">
                {sourceCatalog.map((source) => (
                  <label className="community-selector-row" key={source.name}>
                    <input
                      checked={draft.sources.includes(source.name)}
                      type="checkbox"
                      onChange={() => toggleDraftListValue("sources", source.name)}
                    />
                    <span>
                      <strong>{source.name}</strong>
                      <small>{source.description || source.type || "source"}</small>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="community-selector-panel">
              <h3>Модули сервисов</h3>
              <div className="community-selector-list">
                {serviceCatalog.map((service) => (
                  <label className="community-selector-row" key={service.id}>
                    <input
                      checked={draft.services.includes(service.id)}
                      type="checkbox"
                      onChange={() => toggleDraftListValue("services", service.id)}
                    />
                    <span>
                      <strong>{service.title ?? service.id}</strong>
                      <small>{service.id} · {serviceCategoryLabel(service.category)}</small>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="timezone-actions community-editor-actions">
            {profiles.some((profile) => profile.id === draft.id) && (
              <button className="danger-button" disabled={busyAction === "save"} type="button" onClick={deleteDraft}>
                Удалить
              </button>
            )}
            <button className="ghost-button" type="button" onClick={() => setEditorOpen(false)}>
              Отмена
            </button>
            <button className="primary-button" disabled={busyAction === "save"} type="button" onClick={saveDraft}>
              Сохранить
            </button>
          </div>
        </DialogPanel>
      )}
    </motion.div>
  );
}
