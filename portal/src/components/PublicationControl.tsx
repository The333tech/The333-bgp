import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconPower, IconX } from "@tabler/icons-react";
import { ApiError, type AuthState, apiFetch } from "../api/client";
import type { PublicationStatus } from "../types/api";

export function PublicationControl({ auth, locked, onChanged }: {
  auth: AuthState;
  locked: boolean;
  onChanged: () => void;
}) {
  const [status, setStatus] = useState<PublicationStatus | null>(null);
  const [requested, setRequested] = useState<"pause" | "retry" | "resume" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const paused = status?.mode === "paused" && status.confirmed;
  const uncertain = Boolean(status && status.mode !== "publishing" && !paused);
  const intent = paused ? "resume" : uncertain ? "retry" : "pause";
  const open = requested === intent && Boolean(status) && !locked;

  const refresh = useCallback(async () => {
    try {
      setStatus(await apiFetch<PublicationStatus>("/api/routes/publication", auth));
    } catch {
      setStatus(null);
    }
  }, [auth]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    // A background confirmation must never turn a retry into a resume.
    if (!open) setRequested(null);
    else if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  const execute = async () => {
    if (!open || busy) return;
    const action = requested === "resume" ? "resume" : "pause";
    setBusy(true);
    setError(null);
    try {
      setStatus(await apiFetch<PublicationStatus>(`/api/routes/publication/${action}`, auth, { method: "POST" }));
      setRequested(null);
      onChanged();
    } catch (err) {
      let message = "Не удалось подтвердить изменение BGP. Проверьте состояние пиров.";
      if (err instanceof ApiError) {
        try {
          const detail: unknown = JSON.parse(err.body).detail;
          if (typeof detail === "string") message = detail;
        } catch { /* A proxy can return a non-JSON error. */ }
      }
      setError(message);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return <>
    <button className={`publication-button ${paused ? "paused" : ""}`} type="button"
      disabled={locked || busy || !status} onClick={() => { setError(null); setRequested(intent); }}
      title="Управлять публикацией маршрутов через все BGP-пиры GoBGP">
      <IconPower size={18} stroke={2} />
      <span>{!status ? "BGP: проверка состояния" : uncertain ? "Повторить остановку BGP" : paused ? "BGP: публикация остановлена" : "Экстренная пауза BGP"}</span>
    </button>
    {uncertain && <p className="publication-hint" role="alert">Остановка всех пиров не подтверждена. Проверьте GoBGP и роутеры.</p>}
    {open && createPortal(<dialog ref={dialog} className="product-update-dialog publication-dialog"
      aria-labelledby="publication-title" onCancel={(event) => { if (busy) event.preventDefault(); else setRequested(null); }}>
      <div className="panel-title">
        <h2 id="publication-title">{paused ? "Возобновить публикацию?" : uncertain ? "Повторить остановку BGP?" : "Остановить публикацию BGP?"}</h2>
        <button className="icon-button" type="button" title="Закрыть" aria-label="Закрыть" disabled={busy}
          onClick={() => setRequested(null)}><IconX size={20} /></button>
      </div>
      <p>{uncertain ? "Предыдущая остановка не была подтверждена. Повторная команда отключит все BGP-пиры этого экземпляра GoBGP." : paused
        ? "GoBGP проверит последний удачный набор маршрутов и включит только пиры, которые работали до паузы. Это не подтверждает доступность VPN."
        : "GoBGP отключит все свои BGP-пиры. После обработки отключения сессий роутеры перестанут получать маршруты от этого экземпляра. Другие правила роутеров не меняются."}</p>
      {error && <p className="action-status-box bad" role="alert">{error}</p>}
      <div className="publication-dialog-actions">
        <button className="ghost-button" type="button" disabled={busy} onClick={() => setRequested(null)}>Отмена</button>
        <button className={paused ? "primary-button" : "danger-button"} type="button" disabled={busy}
          onClick={() => void execute()}>{busy ? "Проверяем GoBGP…" : paused ? "Возобновить" : "Остановить BGP"}</button>
      </div>
    </dialog>, document.body)}
  </>;
}
