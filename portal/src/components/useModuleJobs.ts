import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, type AuthState } from "../api/client";

export type PortalJobStatus = "queued" | "running" | "cancel_requested" | "succeeded" | "failed" | "cancelled";

export type PortalJob = {
  id: string;
  kind?: string;
  key?: string;
  title?: string;
  status?: PortalJobStatus;
  stage?: string;
  progress_percent?: number | null;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
  duration_seconds?: number | null;
  payload?: Record<string, unknown>;
  result_summary?: Record<string, unknown> | null;
  error?: string | null;
  cancel_requested?: boolean;
  cancellable?: boolean;
};

export type JobsResponse = {
  ok: boolean;
  jobs: PortalJob[];
  time?: string;
};

export type JobStartResponse = {
  ok: boolean;
  job: PortalJob;
  deduplicated?: boolean;
  time?: string;
};

export function jobStatusLabel(status?: PortalJobStatus): string {
  if (status === "queued") return "в очереди";
  if (status === "running") return "выполняется";
  if (status === "cancel_requested") return "остановка";
  if (status === "succeeded") return "готово";
  if (status === "failed") return "ошибка";
  if (status === "cancelled") return "отменено";
  return "неизвестно";
}

export function jobIsActive(job?: PortalJob): boolean {
  return ["queued", "running", "cancel_requested"].includes(job?.status ?? "");
}

function isModuleJob(job: PortalJob) {
  return ["route_update", "service_source_refresh", "service_candidates_refresh"].includes(job.kind ?? "");
}

function validStatus(job: PortalJob) {
  return job.id && (jobIsActive(job) || ["succeeded", "failed", "cancelled"].includes(job.status ?? ""));
}

export function useModuleJobs(auth: AuthState, invalidate: () => void, refreshData: () => void) {
  const [jobs, setJobs] = useState<PortalJob[] | null>(null);
  const [issue, setIssue] = useState<"offline" | "unconfirmed" | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string>();
  const last = useRef<PortalJob[] | null>(null);
  const generation = useRef(0);

  const receive = useCallback((next: PortalJob[]) => {
    const previous = last.current;
    last.current = next;
    setJobs(next);
    if (!previous) return;

    const statuses = new Map(previous.map(job => [job.id, job.status]));
    const changed = next.filter(job => statuses.get(job.id) !== job.status);
    if (changed.length) invalidate();
    if (changed.some(job => !jobIsActive(job))) refreshData();
  }, [invalidate, refreshData]);

  const check = useCallback(async () => {
    const request = ++generation.current;
    setChecking(true);
    try {
      // The API returns newest first. Check the full retained window on entry and
      // when a known job falls outside the short poll, never infer completion.
      const current = last.current;
      const active = current?.filter(jobIsActive) ?? [];
      const fetchList = async (limit: number) => {
        const payload = await apiFetch<JobsResponse>(`/api/jobs?limit=${limit}`, auth, { signal: AbortSignal.timeout(8_000) });
        if (!payload.ok || !Array.isArray(payload.jobs)) throw new Error("Нет списка задач");
        return payload.jobs;
      };
      const missing = (list: PortalJob[]) => active.some(job => !list.some(item => item.id === job.id));
      let list = await fetchList(current ? 30 : 200);
      if (request !== generation.current) return;
      if (list.length === 30 && missing(list)) list = await fetchList(200);
      if (request !== generation.current) return;
      const modules = list.filter(isModuleJob);
      if (missing(modules) || !modules.every(validStatus)) {
        setIssue("unconfirmed");
        return;
      }
      // Keep older rows when the short response is truncated, without treating
      // them as newly completed on the next full poll.
      if (current && list.length === 30) {
        const ids = new Set(modules.map(job => job.id));
        modules.push(...current.filter(job => !ids.has(job.id)));
      }
      receive(modules.slice(0, 200));
      setCheckedAt(new Date().toISOString());
      setIssue(null);
    } catch {
      if (request === generation.current) setIssue("offline");
    } finally {
      if (request === generation.current) setChecking(false);
    }
  }, [auth, receive]);

  const accept = useCallback(({ ok, job }: JobStartResponse) => {
    if (!ok || !job || !validStatus(job) || !isModuleJob(job)) throw new Error("Сервер не подтвердил операцию. Обновите статус задач.");
    // Ignore any poll sent before the POST returned its authoritative job.
    generation.current++;
    setChecking(false);
    receive([job, ...(last.current ?? []).filter(item => item.id !== job.id)]);
  }, [receive]);

  useEffect(() => {
    void check();
    return () => { generation.current++; };
  }, [check]);

  const running = Boolean(jobs?.some(jobIsActive));
  useEffect(() => {
    if (checking) return;
    const timer = window.setTimeout(check, running && issue !== "unconfirmed" ? 2200 : issue ? 8000 : 30000);
    return () => window.clearTimeout(timer);
  }, [checking, check, running, issue, checkedAt]);

  return { jobs, issue, checking, checkedAt, check, accept };
}
