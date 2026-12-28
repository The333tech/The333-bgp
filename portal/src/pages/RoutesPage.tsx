import { DialogPanel } from "../components/ui/DialogPanel";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  IconArrowsExchange,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconRefresh,
  IconSearch,
  IconStethoscope,
  IconX,
} from "@tabler/icons-react";
import { type AuthState, apiFetch } from "../api/client";
import type {
  RouteDiffSection,
  RouteLookupResponse,
  RouteProbeResponse,
  RouteSetKind,
  RoutesDiffResponse,
  RoutesResponse,
  RuntimeSettingsResponse,
} from "../types/api";
import { RoutePathDiagnostics } from "../components/RoutePathDiagnostics";
import { downloadAuthenticatedFile } from "../api/download";
import { formatDate, formatRuUnit, formatCount, routeScheduleLabel } from "../lib/format";
import { InfoTip, HelpButton, IconActionButton } from "../components/ui/Hints";
import { MetricCard } from "../components/ui/Cards";
import { RouteExclusionsPanel } from "../components/RouteExclusionsPanel";

const DEFAULT_ROUTE_SETS: Array<{
  kind: RouteSetKind;
  label: string;
  description: string;
}> = [
  {
    kind: "advertised",
    label: "Опубликованные",
    description: "Текущий набор маршрутов в GoBGP."
  },
  {
    kind: "last_good",
    label: "Последний удачный",
    description: "Последний успешно сохранённый набор."
  },
  {
    kind: "service",
    label: "Маршруты модулей сервисов",
    description: "Текущие маршруты включённых модулей сервисов."
  },
  {
    kind: "service_last_good",
    label: "Модули сервисов: последний удачный",
    description: "Последний удачный набор модулей сервисов."
  }
];

const ROUTE_DIFF_SECTIONS: Array<{
  id: RouteDiffSection;
  label: string;
  note: string;
}> = [
  {
    id: "added",
    label: "Добавлено",
    note: "есть в целевом наборе"
  },
  {
    id: "removed",
    label: "Удалено",
    note: "есть только в базовом"
  },
  {
    id: "unchanged",
    label: "Совпадает",
    note: "есть в обоих наборах"
  }
];

function routeSetTone(kind: RouteSetKind): string {
  if (kind === "advertised") return "current";
  if (kind === "last_good") return "last-good";
  if (kind === "service") return "service";
  return "service-last-good";
}

function diffSectionLabel(section: RouteDiffSection): string {
  return ROUTE_DIFF_SECTIONS.find((item) => item.id === section)?.label ?? section;
}

function RouteSetDropdown({
  label,
  value,
  options,
  disabled,
  onChange
}: {
  label: string;
  value: RouteSetKind;
  options: Array<{ kind: RouteSetKind; label: string; description: string }>;
  disabled?: boolean;
  onChange: (value: RouteSetKind) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.kind === value) ?? options[0];

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;

      if (!target) return;
      if (rootRef.current?.contains(target)) return;

      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  return (
    <div className={`route-compare-field route-set-dropdown ${open ? "open" : ""}`} ref={rootRef}>
      <span>{label}</span>
      <button
        className="route-set-dropdown-button"
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        <span>
          <strong>{selected?.label ?? "—"}</strong>
          <small>{selected?.description ?? "Набор маршрутов"}</small>
        </span>
        <IconChevronDown size={16} stroke={2.2} />
      </button>

      {open && (
        <div className="route-set-dropdown-menu" role="listbox">
          {options.map((option) => (
            <button
              key={option.kind}
              className={`route-set-dropdown-option ${option.kind === value ? "active" : ""}`}
              type="button"
              role="option"
              aria-selected={option.kind === value}
              onClick={() => {
                onChange(option.kind);
                setOpen(false);
              }}
            >
              <span>{option.label}</span>
              <small>{option.description}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AddressChanges({ item }: { item: RouteLookupResponse["addresses"][number] }) {
  const change = item.comparison;
  if (!change) return <p className="route-lookup-caveat">Нет данных для сравнения двух публикаций.</p>;
  const title = {
    added: "Появилось покрытие",
    lost: "Адрес потерял покрытие",
    excluded: "Покрытие исчезло, действует исключение",
    same: "Префикс прежний",
    uncovered: "Покрытия не было и нет",
    aggregated: "Сеть укрупнена, адрес по-прежнему покрыт",
    more_specific: "Выбран более точный префикс",
  }[change.coverage];
  return (
    <details className="route-comparison">
      <summary>{title}{change.owners_changed && " · изменились источники"}{change.communities_changed && " · изменилась Community"}</summary>
      <span>Предыдущая публикация: {formatDate(change.previous_at)}</span>
      <span>Префикс: {change.previous_prefix ?? "нет"} → {item.matches[0]?.prefix ?? "нет"}</span>
      {change.previous_prefix && <>
        <span>Прежние источники: {change.previous_owners?.map(owner => owner.title).join(", ") || "нет данных"}</span>
        <span>Прежние Community: {change.previous_communities.join(", ") || "не заданы"}</span>
      </>}
    </details>
  );
}

function PeerCheck({ auth, data }: { auth: AuthState; data: RouteLookupResponse }) {
  const prefixes = [...new Set(data.addresses.flatMap(row =>
    row.matches.filter(m => m.in_gobgp_rib).map(m => m.prefix)))];
  const [peers, setPeers] = useState<string[]>([]);
  const [peer, setPeer] = useState("");
  const [prefix, setPrefix] = useState(prefixes[0]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!prefixes.length || data.publication_mode !== "publishing") return null;
  const check = async () => {
    setBusy(true);
    setMessage("");
    try {
      if (!peers.length) {
        const result = await apiFetch<{ peers: string[] }>("/api/routes/peers", auth);
        setPeers(result.peers);
        setPeer(result.peers[0] ?? "");
        if (!result.peers.length) setMessage("Включённых пиров нет.");
      } else {
        const result = await apiFetch<{ in_adj_out: boolean; checked_at: string }>("/api/routes/peer", auth, {
          method: "POST", body: JSON.stringify({ peer, prefix }),
        });
        setMessage(`${formatDate(result.checked_at)} · ${prefix} ${result.in_adj_out ? "есть" : "отсутствует"} в исходящей таблице для ${peer}. Приём на роутере не проверялся.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Проверка недоступна.");
      setPeers([]);
    } finally {
      setBusy(false);
    }
  };
  return <div className="route-lookup-probe">
    {peers.length > 0 && <>
      <select aria-label="Сеть для проверки" disabled={busy} value={prefix}
        onChange={event => { setPrefix(event.target.value); setMessage(""); }}>
        {prefixes.map(net => <option key={net}>{net}</option>)}
      </select>
      <select aria-label="Пир GoBGP" disabled={busy} value={peer}
        onChange={event => { setPeer(event.target.value); setMessage(""); }}>
        {peers.map(ip => <option key={ip}>{ip}</option>)}
      </select>
    </>}
    <button className="ghost-button" type="button" disabled={busy} onClick={() => void check()}>
      <IconArrowsExchange size={16} />{busy ? "Запрос к GoBGP..." : peers.length ? "Проверить отправку" : "Выбрать пир"}
    </button>
    {message && <span className="route-lookup-probe-result">{message}</span>}
  </div>;
}

export function RoutesPage({
  auth,
  runtimeSettings,
  onOpenAutoUpdate
}: {
  auth: AuthState;
  runtimeSettings: RuntimeSettingsResponse | null;
  onOpenAutoUpdate: () => void;
}) {
  const [routeKind, setRouteKind] = useState<RouteSetKind>("advertised");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [limit, setLimit] = useState(500);
  const [offset, setOffset] = useState(0);
  const [routesData, setRoutesData] = useState<RoutesResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState("");
  const [clientIps, setClientIps] = useState("");
  const [lookupData, setLookupData] = useState<RouteLookupResponse | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const lookupRequestId = useRef(0);
  const [probeBusyAddress, setProbeBusyAddress] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, RouteProbeResponse | string>>({});
  const [diffBase, setDiffBase] = useState<RouteSetKind>("last_good");
  const [diffTarget, setDiffTarget] = useState<RouteSetKind>("advertised");
  const [diffSection, setDiffSection] = useState<RouteDiffSection>("added");
  const [diffQuery, setDiffQuery] = useState("");
  const [debouncedDiffQuery, setDebouncedDiffQuery] = useState("");
  const [diffLimit] = useState(500);
  const [diffOffset, setDiffOffset] = useState(0);
  const [diffData, setDiffData] = useState<RoutesDiffResponse | null>(null);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffCopyStatus, setDiffCopyStatus] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
      setOffset(0);
    }, 250);

    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setOffset(0);
  }, [routeKind, limit]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedDiffQuery(diffQuery.trim());
      setDiffOffset(0);
    }, 250);

    return () => window.clearTimeout(timer);
  }, [diffQuery]);

  useEffect(() => {
    setDiffOffset(0);
  }, [diffBase, diffTarget, diffSection]);

  const loadRoutes = useCallback(async () => {
    setBusy(true);
    setError(null);

    try {
      const params = new URLSearchParams({
        kind: routeKind,
        q: debouncedQuery,
        limit: String(limit),
        offset: String(offset)
      });

      const payload = await apiFetch<RoutesResponse>(`/api/routes?${params.toString()}`, auth);
      setRoutesData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [auth, debouncedQuery, limit, offset, routeKind]);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes]);

  const loadDiff = useCallback(async (openModal = false) => {
    setDiffBusy(true);
    setDiffError(null);

    try {
      const params = new URLSearchParams({
        base: diffBase,
        target: diffTarget,
        section: diffSection,
        q: debouncedDiffQuery,
        limit: String(diffLimit),
        offset: String(diffOffset)
      });

      const payload = await apiFetch<RoutesDiffResponse>(`/api/routes/diff?${params.toString()}`, auth);
      setDiffData(payload);
      if (openModal) setDiffModalOpen(true);
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffBusy(false);
    }
  }, [auth, debouncedDiffQuery, diffBase, diffLimit, diffOffset, diffSection, diffTarget]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  const routeSets = routesData?.available_sets?.length
    ? routesData.available_sets
    : diffData?.available_sets?.length
      ? diffData.available_sets
      : DEFAULT_ROUTE_SETS;
  const currentStart = routesData?.filtered_count ? routesData.offset + 1 : 0;
  const currentEnd = routesData ? Math.min(routesData.offset + routesData.routes.length, routesData.filtered_count) : 0;
  const canGoBack = Boolean(routesData && routesData.offset > 0);
  const canGoForward = Boolean(routesData && routesData.offset + routesData.limit < routesData.filtered_count);
  const diffFilteredCount = diffData?.filtered_counts?.[diffSection] ?? 0;
  const diffStart = diffFilteredCount ? (diffData?.offset ?? 0) + 1 : 0;
  const diffEnd = diffData ? Math.min(diffData.offset + diffData.routes.length, diffFilteredCount) : 0;
  const canDiffGoBack = Boolean(diffData && diffData.offset > 0);
  const canDiffGoForward = Boolean(diffData && diffData.offset + diffData.limit < diffFilteredCount);

  const copyVisibleRoutes = async () => {
    if (!routesData?.routes.length) return;

    try {
      await navigator.clipboard.writeText(routesData.routes.join("\n"));
      setCopyStatus(`Скопировано: ${formatRuUnit(routesData.routes.length, "маршрут", "маршрута", "маршрутов")}`);
    } catch (err) {
      setCopyStatus(err instanceof Error ? err.message : "Не удалось скопировать маршруты");
    }
  };

  const copyVisibleDiffRoutes = async () => {
    if (!diffData?.routes.length) return;

    try {
      await navigator.clipboard.writeText(diffData.routes.join("\n"));
      setDiffCopyStatus(`Скопировано: ${formatRuUnit(diffData.routes.length, "маршрут", "маршрута", "маршрутов")}`);
    } catch (err) {
      setDiffCopyStatus(err instanceof Error ? err.message : "Не удалось скопировать отличия");
    }
  };

  const swapDiffSets = () => {
    setDiffBase(diffTarget);
    setDiffTarget(diffBase);
    setDiffOffset(0);
  };

  const downloadRouteFile = async () => {
    if (!routesData?.file?.exists) return;
    try {
      await downloadAuthenticatedFile(
        `/api/routes/download?kind=${encodeURIComponent(routeKind)}`,
        auth,
        routesData.file.name,
      );
      setCopyStatus(`Файл ${routesData.file.name} скачан.`);
    } catch (err) {
      setCopyStatus(err instanceof Error ? err.message : "Не удалось скачать файл маршрутов");
    }
  };

  const routeAutoUpdate = runtimeSettings?.route_auto_update;

  const runLookup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = lookupQuery.trim();
    if (!value) return;
    const requestId = ++lookupRequestId.current;
    setLookupBusy(true);
    setLookupError(null);
    setLookupData(null);
    setProbeResults({});
    try {
      const payload = await apiFetch<RouteLookupResponse>("/api/routes/lookup", auth, {
        method: "POST",
        body: JSON.stringify({ query: value, client_ips: clientIps.split(/[\s,;]+/).filter(Boolean) }),
      });
      if (requestId === lookupRequestId.current) setLookupData(payload);
    } catch (err) {
      if (requestId === lookupRequestId.current) setLookupError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === lookupRequestId.current) setLookupBusy(false);
    }
  };

  const runProbe = async (address: string) => {
    const lookupId = lookupRequestId.current;
    setProbeBusyAddress(address);
    setProbeResults((current) => ({ ...current, [address]: "" }));
    try {
      const result = await apiFetch<RouteProbeResponse>("/api/routes/probe", auth, {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      if (lookupId === lookupRequestId.current) setProbeResults((current) => ({ ...current, [address]: result }));
    } catch (err) {
      if (lookupId === lookupRequestId.current) setProbeResults((current) => ({ ...current, [address]: err instanceof Error ? err.message : String(err) }));
    } finally {
      setProbeBusyAddress(null);
    }
  };

  const renderProbeResult = (address: string) => {
    const result = probeResults[address];
    if (!result) return null;
    if (typeof result === "string") {
      return <span className="route-lookup-probe-result" role="alert">{result}</span>;
    }
    return (
      <span className="route-lookup-probe-result" role="status">
        {result.tcp_443_connected
          ? `TCP/443 из Backend доступен (${result.elapsed_ms} мс).`
          : "TCP/443 из Backend не ответил. Это может быть ограничение сервиса или сети."}
      </span>
    );
  };

  return (
    <motion.div className="dashboard routes-page" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <div className="compact-summary-grid">
        <MetricCard
          label="Всего в наборе"
          value={formatCount(routesData?.total_count)}
          note={routesData?.label ?? "выбранный набор"}
          tone="blue"
        />
        <MetricCard
          label="Найдено"
          value={formatCount(routesData?.filtered_count)}
          note={debouncedQuery ? "после фильтра" : "без фильтра"}
          tone={debouncedQuery ? "ok" : undefined}
        />
        <MetricCard
          label="Автообновление маршрутов"
          value={routeAutoUpdate ? (routeAutoUpdate.enabled ? "Включено" : "Выключено") : "—"}
          note={routeAutoUpdate ? routeScheduleLabel(routeAutoUpdate) : "настройки загружаются"}
          tone={routeAutoUpdate?.enabled ? "ok" : "warn"}
          onClick={onOpenAutoUpdate}
          ariaLabel="Настроить автообновление маршрутов"
        />
        <MetricCard
          label="Файл"
          value={routesData?.file?.exists ? routesData.file.name : "нет файла"}
          note={routesData?.file?.mtime ? `скачать · ${formatDate(routesData.file.mtime)}` : "данные не найдены"}
          tone={routesData?.file?.exists ? undefined : "bad"}
          valueClassName="route-file-name"
          onClick={routesData?.file?.exists ? downloadRouteFile : undefined}
          ariaLabel={routesData?.file?.exists ? `Скачать ${routesData.file.name}` : "Файл маршрутов недоступен"}
        />
      </div>

      <section className="panel-card route-lookup-panel" aria-label="Проверка адреса по маршрутам">
        <div className="panel-title">
          <div>
            <h2>Проверка адреса</h2>
            <p>По последнему успешно применённому набору. Установка маршрута на MikroTik здесь не проверяется.</p>
          </div>
          <span className="pill">только чтение</span>
        </div>
        <form className="route-lookup-form" onSubmit={(event) => void runLookup(event)}>
          <label className="route-search-field">
            <IconSearch size={17} stroke={2} />
            <input
              aria-label="IP-адрес или домен"
              value={lookupQuery}
              onChange={(event) => {
                lookupRequestId.current += 1;
                setLookupQuery(event.target.value);
                setLookupData(null);
                setLookupError(null);
                setLookupBusy(false);
                setProbeResults({});
              }}
              placeholder="IP-адрес или домен"
              maxLength={253}
            />
          </label>
          <label className="route-search-field">
            <input aria-label="IP клиента для домена" placeholder="IP клиента для домена (необязательно)"
              value={clientIps} maxLength={750} onChange={(event) => {
                lookupRequestId.current += 1;
                setClientIps(event.target.value);
                setLookupData(null);
                setLookupError(null);
                setLookupBusy(false);
                setProbeResults({});
              }} />
          </label>
          <button className="primary-button" type="submit" disabled={lookupBusy || !lookupQuery.trim()}>
            {lookupBusy ? "Проверяю..." : "Проверить"}
          </button>
        </form>
        {lookupError && <div className="action-status-box bad" role="alert">{lookupError}</div>}
        {lookupData && (
          <div className="route-lookup-results" aria-live="polite">
            <div className="route-lookup-meta">
              <span>Снимок: {lookupData.snapshot_updated_at ? formatDate(lookupData.snapshot_updated_at) : "время неизвестно"}</span>
              {lookupData.kind === "domain" && <span>DNS на сервере: {formatDate(lookupData.checked_at)}</span>}
            </div>
            {lookupData.dns_error && <div className="action-status-box bad">{lookupData.dns_error}</div>}
            {!!lookupData.client_ipv6?.length && <p className="route-lookup-caveat">
              IPv6 клиента: {lookupData.client_ipv6.join(", ")}. Сервис публикует только IPv4, эти адреса не проверялись.
            </p>}
            {lookupData.exclusions_known === false && <p className="route-lookup-caveat">Состояние исключений не подтверждено.</p>}
            {lookupData.dns_truncated && <p className="route-lookup-caveat">DNS вернул больше 16 адресов; показаны только первые 16. Остальные могут иметь другой маршрут.</p>}
            {lookupData.rib_error && <div className="action-status-box warn">{lookupData.rib_error}</div>}
            {lookupData.publication_mode && lookupData.publication_mode !== "publishing" && (
              <div className="action-status-box warn">Публикация BGP сейчас остановлена или её состояние не подтверждено.</div>
            )}
            {lookupData.addresses.map((item) => (
              <div className="route-lookup-address" key={item.address}>
                <div className="route-lookup-address-header">
                  <code>{item.address}</code>
                  <span>{item.match_count ? `${formatCount(item.match_count)} совпадений` : "совпадений нет"}</span>
                </div>
                {item.from_client && <strong>IP клиента · {item.server_answer == null ? "ответ DNS сервера неизвестен" :
                  item.server_answer ? "совпадает с DNS сервера" : "нет в текущем ответе DNS сервера"}</strong>}
                {!item.from_client && item.server_answer && <span>DNS сервера</span>}
                <AddressChanges item={item} />
                {item.exclusion && <p className="route-lookup-caveat">Действует исключение: {item.exclusion}.</p>}
                {item.last_seen && <p className="route-lookup-caveat">Последний ответ при сборе: {formatDate(item.last_seen)}.
                  {item.in_grace && " Адрес временно сохранён в кэше при смене ответа или сбое DNS."}</p>}
                {lookupData.origin_available && item.match_count > 0 && (
                  <p className="route-lookup-caveat">
                    Источники адреса: {(item.origins ?? []).map((origin) =>
                      `${origin.kind === "service" ? "модуль" : "источник"} «${origin.title}»`
                    ).join(", ") || "не определены"}.
                    {(item.origins?.length ?? 0) > 1 && " Адрес общий для нескольких источников или сервисов."}
                  </p>
                )}
                {item.matches.map((match, index) => (
                  <div className="route-lookup-match" key={match.prefix}>
                    <code>{match.prefix}</code>
                    <span>{index === 0 ? "самый длинный префикс" : "перекрывающий префикс"}{!match.prefix.endsWith("/32") && " · охватывает сеть"}</span>
                    {match.communities.length > 0 && <small>Community: {match.communities.join(", ")}</small>}
                    <small className={match.in_gobgp_rib === false ? "route-lookup-rib-missing" : ""}>
                      GoBGP RIB: {match.in_gobgp_rib === true ? "префикс найден" : match.in_gobgp_rib === false ? "префикс отсутствует" : "не проверено"}
                    </small>
                  </div>
                ))}
                {item.match_count > item.matches.length && <small>Показаны первые {item.matches.length} совпадений.</small>}
                {item.probe_allowed && item.matches.some((match) => match.in_gobgp_rib === true)
                  && lookupData.publication_mode === "publishing" && (
                    <div className="route-lookup-probe">
                      <button className="ghost-button" type="button" onClick={() => void runProbe(item.address)} disabled={probeBusyAddress !== null}>
                        <IconStethoscope size={16} stroke={2} />
                        {probeBusyAddress === item.address ? "Проверяю..." : "Проверить TCP/443"}
                      </button>
                      {renderProbeResult(item.address)}
                    </div>
                  )}
              </div>
            ))}
            <PeerCheck data={lookupData} auth={auth} />
            {lookupData.addresses.some((item) => item.match_count > 0) && (
              <div className="route-lookup-next-checks">
                <strong>Дальше на MikroTik</strong>
                <span>BGP-сессия: проверьте state=established и prefix-count через <code>/routing/bgp/session/print detail</code>.</span>
                <span>Маршрут: проверьте активный префикс и его gateway в IP → Routes. Наличие в GoBGP RIB не подтверждает приём роутером.</span>
                <span>VPN: проверьте на MikroTik активный gateway, свежий AWG handshake и рост счётчиков передачи при тесте; затем проверьте выход с LAN-клиента. DNS клиента может отличаться от DNS сервера.</span>
              </div>
            )}
            {lookupData.addresses.length > 0 && lookupData.addresses.every((item) => item.match_count === 0) && (
              <p className="route-lookup-caveat">В последнем успешном наборе нет маршрута для этих адресов. Фактическую таблицу MikroTik можно проверить отдельно.</p>
            )}
            {lookupData.addresses.some((item) => item.match_count > 0) && <p className="route-lookup-caveat">Пробник устанавливает только TCP-соединение с выбранным публичным IPv4:443 из контейнера Backend. Сервис может не принимать соединения на 443. Успех не доказывает приём маршрута MikroTik или выход LAN-клиента через VPN. {!lookupData.origin_available && "Исходный источник префикса в снимке не сохранён или не подтверждён."}</p>}
            {lookupData.addresses.length > 0 && <RoutePathDiagnostics key={`${lookupData.normalized}|${lookupData.checked_at}`} lookup={lookupData} />}
          </div>
        )}
      </section>

      <RouteExclusionsPanel auth={auth} onApplied={() => { void loadRoutes(); void loadDiff(); }} />

      <div className="panel-card route-control-panel">
        <div className="panel-title">
          <div>
            <h2>Просмотр маршрутов</h2>
            <p>Поиск и просмотр сохранённых наборов маршрутов без применения изменений.</p>
          </div>
          <span className={`pill route-live-pill ${busy ? "loading" : ""}`}>{busy ? "загрузка" : "только чтение"}</span>
        </div>

        <div className="route-set-grid">
          {routeSets.map((set) => (
            <button
              key={set.kind}
              className={`route-set-button ${routeSetTone(set.kind)} ${routeKind === set.kind ? "active" : ""}`}
              type="button"
              onClick={() => setRouteKind(set.kind)}
            >
              <span>{set.label}</span>
              <small>{set.description}</small>
            </button>
          ))}
        </div>

        <div className="route-toolbar">
          <label className="route-search-field">
            <IconSearch size={17} stroke={2} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Найти CIDR или часть адреса"
            />
          </label>

          <label className="route-limit-field">
            <span>Строк</span>
            <select className="select-input" value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
              <option value={100}>100</option>
              <option value={500}>500</option>
              <option value={1000}>1000</option>
              <option value={2000}>2000</option>
            </select>
          </label>

          <div className="route-toolbar-actions">
            <IconActionButton
              className="small-action-button"
              disabled={busy}
              onClick={loadRoutes}
              label="Обновить список маршрутов"
              helpText={`Обновить данные:
Повторно читает выбранный набор маршрутов из backend.
Маршруты не применяются и не изменяются.`}
            >
              <IconRefresh size={15} stroke={2.2} />
            </IconActionButton>
            <IconActionButton
              className="small-action-button"
              disabled={!routesData?.routes.length}
              onClick={copyVisibleRoutes}
              label="Скопировать видимые маршруты"
              helpText={`Скопировать видимую страницу:
Копирует только строки, которые сейчас показаны в списке.
Фильтр и лимит учитываются.`}
            >
              <IconCopy size={15} stroke={2.2} />
            </IconActionButton>
          </div>
        </div>

        {copyStatus && <div className="route-copy-status">{copyStatus}</div>}
        {error && <div className="action-status-box bad">{error}</div>}
      </div>

      <div className="panel-card route-list-panel">
        <div className="panel-title">
          <div>
            <h2>{routesData?.label ?? "Маршруты"}</h2>
            <p>{routesData?.description ?? "Загрузка набора маршрутов."}</p>
          </div>
          <span className="pill">
            {routesData ? `${formatCount(currentStart)}-${formatCount(currentEnd)} из ${formatCount(routesData.filtered_count)}` : "—"}
          </span>
        </div>

        {routesData?.routes.length ? (
          <div className="route-list" tabIndex={0} role="region" aria-label="Список маршрутов">
            {routesData.routes.map((route, index) => (
              <div className="route-row" key={`${route}-${routesData.offset + index}`}>
                <span className="route-row-index">{formatCount(routesData.offset + index + 1)}</span>
                <code className="scroll-drag-x">{route}</code>
              </div>
            ))}
          </div>
        ) : (
          <div className="route-empty-state">
            {busy ? "Загружаю маршруты..." : "Маршруты по текущему фильтру не найдены."}
          </div>
        )}

        <div className="route-pagination">
          <HelpButton
            className="route-page-button"
            disabled={!canGoBack || busy}
            onClick={() => setOffset(Math.max(0, offset - limit))}
            helpLabel="Предыдущая страница"
            helpText={`Предыдущая страница:
Показывает предыдущие строки выбранного набора маршрутов.
Маршруты не изменяются.`}
          >
            <IconChevronLeft size={16} stroke={2.2} />
            Назад
          </HelpButton>

          <span className="route-page-range">{routesData ? `${formatCount(currentStart)}-${formatCount(currentEnd)}` : "—"}</span>

          <HelpButton
            className="route-page-button"
            disabled={!canGoForward || busy}
            onClick={() => setOffset(offset + limit)}
            helpLabel="Следующая страница"
            helpText={`Следующая страница:
Показывает следующие строки выбранного набора маршрутов.
Маршруты не изменяются.`}
          >
            Далее
            <IconChevronRight size={16} stroke={2.2} />
          </HelpButton>
        </div>
      </div>

      <div className="panel-card route-diff-panel">
        <div className="panel-title">
          <div>
            <h2>Сравнение наборов</h2>
            <p>Показывает отличия между двумя сохранёнными наборами без применения маршрутов.</p>
          </div>
          <span className={`pill route-live-pill ${diffBusy ? "loading" : ""}`}>{diffBusy ? "загрузка" : "только чтение"}</span>
        </div>

        <div className="route-diff-controls">
          <RouteSetDropdown
            label="Было"
            value={diffBase}
            options={routeSets}
            disabled={diffBusy}
            onChange={setDiffBase}
          />

          <IconActionButton
            className="route-swap-button"
            disabled={diffBusy}
            onClick={swapDiffSets}
            label="Поменять наборы местами"
            helpText={`Поменять местами:
Базовый и целевой наборы меняются местами.
Это удобно, когда нужно посмотреть обратную разницу.`}
          >
            <IconArrowsExchange size={16} stroke={2.2} />
          </IconActionButton>

          <RouteSetDropdown
            label="Стало"
            value={diffTarget}
            options={routeSets}
            disabled={diffBusy}
            onChange={setDiffTarget}
          />

          <label className="route-search-field route-diff-search">
            <IconSearch size={17} stroke={2} />
            <input
              value={diffQuery}
              onChange={(event) => setDiffQuery(event.target.value)}
              placeholder="Фильтр отличий"
            />
            <InfoTip
              label="Как работает фильтр отличий"
              text={`Фильтр отличий:
Ищет текст внутри строк выбранной секции сравнения.
Примеры: 8.8, 64.233, /24, 192.168.
Доменные имена здесь не ищутся, только строки маршрутов.`}
            />
          </label>

          <div className="route-toolbar-actions">
            <HelpButton
              className="ghost-button route-open-diff-button"
              disabled={diffBusy || !diffData}
              onClick={() => setDiffModalOpen(true)}
              helpLabel="Показать список отличий"
              helpText={`Показать список отличий:
Открывает текущие строки выбранной секции сравнения в отдельном окне.
Маршруты не применяются и не изменяются.`}
            >
              Показать отличия
            </HelpButton>
            <IconActionButton
              className="small-action-button"
              disabled={diffBusy}
              onClick={() => void loadDiff(true)}
              label="Обновить сравнение"
              helpText={`Обновить сравнение:
Повторно читает оба набора и пересчитывает отличия.
После расчёта открывает список отличий в отдельном окне.
Маршруты не применяются и не изменяются.`}
            >
              <IconRefresh size={15} stroke={2.2} />
            </IconActionButton>
            <IconActionButton
              className="small-action-button"
              disabled={!diffData?.routes.length}
              onClick={copyVisibleDiffRoutes}
              label="Скопировать видимые отличия"
              helpText={`Скопировать видимые отличия:
Копирует строки выбранной секции сравнения.
Фильтр и страница учитываются.`}
            >
              <IconCopy size={15} stroke={2.2} />
            </IconActionButton>
          </div>
        </div>

        <div className="route-diff-summary-grid">
          <div className="route-diff-stat base">
            <span>Было</span>
            <strong>{formatCount(diffData?.counts.base)}</strong>
          </div>
          <div className="route-diff-stat target">
            <span>Стало</span>
            <strong>{formatCount(diffData?.counts.target)}</strong>
          </div>
          <button
            className={`route-diff-stat added ${diffSection === "added" ? "active" : ""}`}
            type="button"
            onClick={() => setDiffSection("added")}
          >
            <span>Добавлено</span>
            <strong>{formatCount(diffData?.counts.added)}</strong>
          </button>
          <button
            className={`route-diff-stat removed ${diffSection === "removed" ? "active" : ""}`}
            type="button"
            onClick={() => setDiffSection("removed")}
          >
            <span>Удалено</span>
            <strong>{formatCount(diffData?.counts.removed)}</strong>
          </button>
          <button
            className={`route-diff-stat unchanged ${diffSection === "unchanged" ? "active" : ""}`}
            type="button"
            onClick={() => setDiffSection("unchanged")}
          >
            <span>Совпадает</span>
            <strong>{formatCount(diffData?.counts.unchanged)}</strong>
          </button>
        </div>

        <div className="route-diff-section-row">
          {ROUTE_DIFF_SECTIONS.map((item) => (
            <button
              key={item.id}
              className={`route-diff-section-button ${item.id} ${diffSection === item.id ? "active" : ""}`}
              type="button"
              onClick={() => setDiffSection(item.id)}
            >
              <span>{item.label}</span>
              <small>{item.note}</small>
            </button>
          ))}
        </div>

        {diffCopyStatus && <div className="route-copy-status">{diffCopyStatus}</div>}
        {diffError && <div className="action-status-box bad">{diffError}</div>}

        <div className="route-diff-inline-note">
          {diffData
            ? `${diffSectionLabel(diffSection)}: ${formatCount(diffFilteredCount)} строк. Откройте список отличий отдельным окном.`
            : "Сравнение загружается автоматически. Подробный список открывается отдельным окном."}
        </div>
      </div>

      {diffModalOpen && (
        <DialogPanel className="route-diff-modal" label="Список отличий маршрутов">
          <div className="panel-title route-diff-list-title">
            <div>
              <h2>{diffSectionLabel(diffSection)}</h2>
              <p>
                {diffData
                  ? `${formatCount(diffStart)}-${formatCount(diffEnd)} из ${formatCount(diffFilteredCount)} · ${diffData.base.label} → ${diffData.target.label}`
                  : "Загрузка отличий."}
              </p>
            </div>
            <button
              className="icon-button"
              type="button"
              onClick={() => setDiffModalOpen(false)}
              aria-label="Закрыть список отличий"
            >
              <IconX size={17} stroke={2.2} />
            </button>
          </div>

          <div className="route-diff-modal-meta">
            <span className="pill">{debouncedDiffQuery ? "с фильтром" : "без фильтра"}</span>
            <span className={`pill route-live-pill ${diffBusy ? "loading" : ""}`}>{diffBusy ? "загрузка" : "только чтение"}</span>
          </div>

          {diffData?.routes.length ? (
            <div className="route-list route-diff-list route-diff-modal-list" tabIndex={0} role="region" aria-label="Список отличий">
              {diffData.routes.map((route, index) => (
                <div className={`route-row diff-${diffSection}`} key={`${diffSection}-${route}-${diffData.offset + index}`}>
                  <span className="route-row-index">{formatCount(diffData.offset + index + 1)}</span>
                  <code className="scroll-drag-x">{route}</code>
                </div>
              ))}
            </div>
          ) : (
            <div className="route-empty-state route-diff-empty-state">
              {diffBusy ? "Считаю отличия..." : "В выбранной секции отличий нет."}
            </div>
          )}

          <div className="route-pagination">
            <HelpButton
              className="route-page-button"
              disabled={!canDiffGoBack || diffBusy}
              onClick={() => setDiffOffset(Math.max(0, diffOffset - diffLimit))}
              helpLabel="Предыдущая страница отличий"
              helpText={`Предыдущая страница:
Показывает предыдущие строки выбранной секции сравнения.
Маршруты не изменяются.`}
            >
              <IconChevronLeft size={16} stroke={2.2} />
              Назад
            </HelpButton>

            <span className="route-page-range">{diffData ? `${formatCount(diffStart)}-${formatCount(diffEnd)}` : "—"}</span>

            <HelpButton
              className="route-page-button"
              disabled={!canDiffGoForward || diffBusy}
              onClick={() => setDiffOffset(diffOffset + diffLimit)}
              helpLabel="Следующая страница отличий"
              helpText={`Следующая страница:
Показывает следующие строки выбранной секции сравнения.
Маршруты не изменяются.`}
            >
              Далее
              <IconChevronRight size={16} stroke={2.2} />
            </HelpButton>
          </div>
        </DialogPanel>
      )}
    </motion.div>
  );
}
