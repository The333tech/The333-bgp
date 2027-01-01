import { useEffect, useRef, useState } from "react";
import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import { apiFetch, type AuthState } from "../api/client";
import type { ProductUpdateVersion } from "./useProductUpdates";

type Impact = {
  service: "ready" | "refresh" | "disabled" | "unknown" | "custom";
  standard_path: boolean;
  compose_created?: string | null;
  compose_installed?: string | null;
  core_version?: string | null;
};

function risk(report: Impact | null, version: ProductUpdateVersion) {
  const prior = report?.compose_created;
  const now = report?.compose_installed;
  const current = report?.core_version;
  const target = version.core_version;
  if (current && target && current !== target) {
    return `Меняется GoBGP Core: ${current} → ${target}. При замене контейнера BGP-сессии прервутся.`;
  }
  if (prior && now && prior !== now) {
    return `Docker Compose изменился с ${prior} на ${now}. Он может пересоздать GoBGP даже без смены версии Core.`;
  }
  if (!prior || !now || !current || !target) {
    return "Версии Compose или GoBGP Core не удалось сопоставить. Перерыв BGP исключить нельзя.";
  }
  return "";
}

export function UpdatePreflight({ auth, target, busy, checking, onRefresh, onStart, label }: {
  auth: AuthState;
  target?: ProductUpdateVersion;
  busy: boolean;
  checking: boolean;
  onRefresh: () => Promise<void>;
  onStart: () => Promise<void>;
  label: string;
}) {
  const [report, setReport] = useState<Impact | null>(null);
  const [inspecting, setInspecting] = useState(true);
  const [warning, setWarning] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);

  const inspect = async (beforeStart: boolean) => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setInspecting(true);
    let next: Impact | null = null;
    try {
      next = await apiFetch<Impact>("/api/product/update/impact", auth, {
        cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(9000)]),
      });
    } catch {
      // An older updater may not support this check. Never interpret that as safe.
    }
    if (request.signal.aborted) return;
    setReport(next);
    setInspecting(false);
    if (!beforeStart || !target) return;
    const message = risk(next, target);
    if (!message) return onStart();
    setWarning(message);
  };

  useEffect(() => {
    if (warning) dialog.current?.showModal();
  }, [warning]);

  useEffect(() => {
    void inspect(false);
    return () => active.current?.abort();
  }, [auth, target?.channel, target?.version, target?.core_version]);

  const notice = target && (!inspecting || report) ? risk(report, target) : "";
  const repairable = report?.service === "refresh" || report?.service === "disabled";
  const blocked = busy || checking || inspecting;
  return <>
    {notice && <div role="status" className="action-status-box warn update-impact">
      <IconAlertTriangle size={17} aria-hidden /> <span>{notice}</span>
    </div>}
    <div className="timezone-actions updates-actions">
      <button className="ghost-button" type="button" disabled={blocked}
        onClick={() => { void inspect(false); void onRefresh(); }}>
        Проверить обновления
      </button>
      <button className="primary-button" type="button" disabled={blocked || !target}
        onClick={() => void inspect(true)}>{label}</button>
    </div>
    {!inspecting && report?.service !== "ready" && <div className="update-service-note" role="status">
      <strong>Автозапуск службы обновлений</strong>
      {repairable ? <>
        <p>{report?.service === "disabled" ? "Служба отключена в автозапуске." :
          "После перезапуска Docker служба обновлений может не запуститься."}
          {" "}Вне обновления выполни на сервере{report?.standard_path ? ":" : " из каталога установки:"}</p>
        <code>bash {report?.standard_path ? "/opt/the333-bgp" : "."}/scripts/the333bgp.sh install-updater-service</code>
        <p>Потребуется sudo. Перезапустится только служба обновлений.</p>
      </> : <p>{report?.service === "custom" ?
        "Настройки отличаются от штатных. Проверь автозапуск с администратором, не заменяя файл службы." :
        "Не удалось проверить автозапуск. Убедись, что служба обновлений доступна."}</p>}
      <button type="button" className="ghost-button" disabled={blocked} onClick={() => void inspect(false)}>
        <IconRefresh size={16} aria-hidden /> Проверить службу
      </button>
    </div>}
    {warning && <dialog ref={dialog} className="product-update-dialog update-impact-dialog"
      aria-labelledby="impact-title" onClose={() => setWarning("")}>
      <h2 id="impact-title">Возможен перерыв BGP</h2>
      <p>{warning}</p>
      <p>Маршруты на роутерах могут временно исчезнуть. Продолжай, только если сейчас допустим перерыв связи.</p>
      <div className="timezone-actions">
        <button type="button" className="ghost-button" autoFocus onClick={() => dialog.current?.close()}>Отмена</button>
        <button type="button" className="primary-button" disabled={blocked || !target}
          onClick={() => { dialog.current?.close(); void onStart(); }}>Продолжить обновление</button>
      </div>
    </dialog>}
  </>;
}
