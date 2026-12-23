import { useEffect, useState } from "react";
import type { DiagnosticsResponse, ReadyResponse, ServerResourcesResponse } from "../types/api";
import type { ServicesResponse } from "../types/portal";
import type { JobsResponse } from "../components/useModuleJobs";

type DiagnosticFile = { name?: string; path: string; exists: boolean; size?: number; mtime?: string };
type DiagnosticData = DiagnosticsResponse & { files?: DiagnosticFile[] };

type Result<T> = {
  status: "loading" | "ready" | "unauthorized" | "unavailable";
  data?: T;
  checkedAt?: number;
};

function useEndpoint<T>(path: string, generation: number) {
  const [result, setResult] = useState<Result<T>>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    const timer = window.setTimeout(() => controller.abort(), 20_000);

    async function read(): Promise<Result<T>> {
      try {
        const response = await fetch(path, {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
          headers: path === "/api/diagnostics" ? { "x-the333-diagnostics": "compact" } : {},
        });
        if (response.status === 401 || response.status === 403) return { status: "unauthorized" };
        // A structured 503 reports a real readiness failure, not a lost connection.
        if (!response.ok && !(path === "/ready" && response.status === 503)) return { status: "unavailable" };
        const data = await response.json();
        if (!data || typeof data !== "object" || Array.isArray(data) ||
          (path === "/ready" && typeof data.ready !== "boolean") ||
          (path === "/api/services" && !Array.isArray(data.catalog)) ||
          (path === "/api/jobs" && !Array.isArray(data.jobs)) ||
          (path === "/api/diagnostics" && typeof data.ok !== "boolean") ||
          (path === "/api/server-resources" && !data.disk)) return { status: "unavailable" };
        return { status: "ready", data, checkedAt: Date.now() };
      } catch {
        return { status: "unavailable" };
      }
    }

    setResult(previous => ({ ...previous, status: "loading" }));
    void read().then(next => {
      clearTimeout(timer);
      if (!disposed) setResult(next);
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, generation]);
  return result;
}

export function useDiagnostics() {
  const [generation, setGeneration] = useState(0);
  const ready = useEndpoint<ReadyResponse>("/ready", generation);
  const diagnostics = useEndpoint<DiagnosticData>("/api/diagnostics", generation);
  const resources = useEndpoint<ServerResourcesResponse>("/api/server-resources", generation);
  const services = useEndpoint<ServicesResponse>("/api/services", generation);
  const jobs = useEndpoint<JobsResponse>("/api/jobs", generation);
  const results = [ready, diagnostics, resources, services, jobs];
  const unauthorized = results.some(item => item.status === "unauthorized");
  const loading = results.some(item => item.status === "loading");
  const incomplete = results.some(item => item.status === "unavailable");
  const checkedAt = Math.max(...results.map(item => item.checkedAt ?? 0));

  useEffect(() => {
    if (unauthorized) return;
    const timer = window.setTimeout(() => setGeneration(n => n + 1), 30_000);
    return () => clearTimeout(timer);
  }, [generation, unauthorized]);

  return {
    ready: ready.data, diagnostics: diagnostics.data, resources: resources.data,
    services: services.data, jobs: jobs.data?.jobs, loading, unauthorized, incomplete, checkedAt,
    refresh: () => setGeneration(n => n + 1),
  };
}
