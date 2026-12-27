import type { JobsResponse } from "../components/useModuleJobs";
import type {
  DiagnosticsResponse,
  ReadyResponse,
  SourcesResponse,
  UpdateHistoryResponse,
  ServerResourcesResponse,
  RuntimeSettingsResponse,
} from "./api";
import type { ServiceProvider, ServiceRuntimeStat } from "../components/serviceStatusLogic";

export type PortalData = {
  ready: ReadyResponse | null;
  diagnostics: DiagnosticsResponse | null;
  sources: SourcesResponse | null;
  history: UpdateHistoryResponse | null;
  services: ServicesResponse | null;
  serverResources: ServerResourcesResponse | null;
  runtimeSettings: RuntimeSettingsResponse | null;
  jobs: JobsResponse | null;
};

export type ServiceCatalogItem = {
  id: string;
  title?: string;
  description?: string;
  category?: string;
  auto_discovered?: boolean;
  discovery?: {
    source_name?: string;
    source_kind?: string;
    source_code?: string;
    source_url?: string;
    imported_at?: string;
    risk?: ServiceCandidateRisk;
  };
  providers?: ServiceProvider[];
};

type ServiceStateItem = {
  enabled?: boolean;
};

type ServiceRoutesCache = {
  ok?: boolean;
  mode?: string;
  services_count?: number;
  enabled_count?: number;
  unique_before_aggregation?: number;
  final_count?: number;
  aggregate?: boolean;
  service_stats?: ServiceRuntimeStat[];
  time?: string;
};

type ServiceSourceRefreshStatus = {
  ok?: boolean;
  kind?: string;
  label?: string;
  trigger?: string;
  would_apply?: boolean;
  enabled_only?: boolean;
  services_checked?: number;
  providers_checked?: number;
  accepted?: number;
  ignored?: number;
  errors?: string[];
  errors_count?: number;
  warnings_count?: number;
  total_bytes?: number;
  source_versions_count?: number;
  duration_seconds?: number;
  time?: string;
};

type ServiceSourceRefreshItem = {
  kind: string;
  label: string;
  description?: string;
  provider_types?: string[];
  auto: boolean;
  last_refresh?: string | null;
  last_status?: ServiceSourceRefreshStatus | null;
};

type ServiceSourceRefreshResponse = {
  ok: boolean;
  sources?: Record<string, ServiceSourceRefreshItem>;
  updated_at?: string;
  time?: string;
};

export type ServicesResponse = {
  ok: boolean;
  catalog?: ServiceCatalogItem[];
  state?: {
    services?: Record<string, ServiceStateItem>;
  };
  cache?: ServiceRoutesCache;
  source_refresh?: ServiceSourceRefreshResponse;
  candidates_summary?: {
    auto?: boolean;
    last_refresh?: string | null;
    total_count?: number;
    importable_count?: number;
    existing_count?: number;
  };
  time?: string;
};

export type ServiceNoticeTone = "ok" | "warn" | "bad" | "info";

export type ServiceNotice = {
  tone: ServiceNoticeTone;
  text: string;
  pulseKey: number;
};

type ServiceCandidateRisk = {
  level?: string;
  label?: string;
  tone?: "ok" | "warn" | "bad" | string;
  reason?: string;
};

export type ServiceCandidate = {
  id: string;
  first_seen?: string | null;
  title?: string;
  description?: string;
  category?: string;
  source_kind?: string;
  source_name?: string;
  source_code?: string;
  source_url?: string;
  provider?: ServiceProvider;
  risk?: ServiceCandidateRisk;
  score?: number;
  existing?: boolean;
  importable?: boolean;
  existing_aliases?: string[];
  providers_count?: number;
  restorable?: boolean;
  removed_at?: string | null;
  enabled_was?: boolean;
  sha?: string | null;
};

export type ServiceCandidatesResponse = {
  ok: boolean;
  has_baseline?: boolean;
  last_attempt?: string | null;
  next_check?: string | null;
  new_count?: number;
  auto?: boolean;
  auto_interval_seconds?: number;
  last_refresh?: string | null;
  sources?: Array<{
    name?: string;
    api_url?: string;
    ok?: boolean;
    error?: string | null;
    items_count?: number;
  }>;
  candidates?: ServiceCandidate[];
  total_count?: number;
  importable_count?: number;
  existing_count?: number;
  duration_seconds?: number;
  updated_at?: string;
  time?: string;
};

export type ServiceCandidateImportResponse = {
  ok: boolean;
  imported?: Array<{
    id: string;
    title?: string;
    category?: string;
    enabled?: boolean;
  }>;
  imported_count?: number;
  skipped?: Array<{ id?: string; reason?: string }>;
  skipped_count?: number;
  enabled?: boolean;
  catalog_count?: number;
  time?: string;
};

export type ServiceRemoveResponse = {
  ok: boolean;
  removed?: Array<{
    id: string;
    title?: string;
    enabled_was?: boolean;
  }>;
  removed_count?: number;
  skipped?: Array<{ id?: string; reason?: string }>;
  skipped_count?: number;
  catalog_count?: number;
  community_profiles_changed?: number;
  time?: string;
};

export type CommunityProfile = {
  id: string;
  title: string;
  description?: string;
  community: string;
  enabled: boolean;
  sources: string[];
  services: string[];
};

type CommunityCatalogSource = {
  name: string;
  description?: string;
  type?: string;
  enabled?: boolean;
};

type CommunityCatalogService = {
  id: string;
  title?: string;
  category?: string;
};

export type CommunityProfileStat = {
  id?: string;
  title?: string;
  community?: string;
  enabled?: boolean;
  sources?: string[];
  services?: string[];
  unique_before_aggregation?: number;
  errors?: string[];
};

export type CommunitiesResponse = {
  ok: boolean;
  config?: {
    version?: number;
    profiles?: CommunityProfile[];
    updated_at?: string;
  };
  default_community?: string;
  catalog?: {
    sources?: CommunityCatalogSource[];
    services?: CommunityCatalogService[];
  };
  plan?: {
    default_community?: string;
    profiles?: CommunityProfileStat[];
    profiles_count?: number;
    enabled_count?: number;
    unique_before_aggregation?: number;
    final_count?: number;
    tagged_count?: number;
    aggregate?: boolean;
    first_20?: string[];
    last_20?: string[];
    time?: string;
  };
  error?: string;
  time?: string;
};

export type RouteExclusionsStatus = {
  ok: boolean;
  active: string[];
  pending: { exclusions: string[]; started_at: string } | null;
};

export type RouteExclusionsPreview = {
  affected_origins?: { kind: string; title: string }[] | null;
  ok: boolean;
  exclusions: string[];
  active_sha256: string;
  current_count: number;
  candidate_count: number;
  pending: boolean;
  change: {
    current_sha256: string;
    candidate_sha256: string;
    added_prefixes: number;
    removed_prefixes: number;
    changed_communities: number;
    coverage_added_addresses: number;
    coverage_removed_addresses: number;
    requires_approval: boolean;
    reasons?: string[];
  };
};

export type SystemBackupItem = {
  name: string;
  size_bytes?: number;
  mtime?: string;
  created_at?: string;
  trigger?: string;
  product_version?: string;
  product_channel?: string;
  files_count?: number;
  data_files_count?: number;
  config_files_count?: number;
  total_bytes?: number;
  schema_version?: number;
  restore_supported?: boolean;
  warning?: string | null;
};

export type SystemBackupsResponse = {
  ok: boolean;
  backups: SystemBackupItem[];
  retention?: number;
  max_bytes?: number;
  automatic_backup?: RuntimeSettingsResponse["automatic_backup"];
  scope?: string[];
  excluded?: string[];
  time?: string;
};

export type ServiceSortMode = "az" | "za" | "enabled" | "routes-desc" | "routes-asc" | "issues";
export type CandidateSortMode = "new" | "existing" | "score" | "az" | "za";

export type SourcePreviewResponse = {
  ok: boolean;
  mode?: string;
  would_apply?: boolean;
  source?: {
    name?: string;
    enabled?: boolean;
    type?: string;
    url?: string;
    description?: string;
  };
  stat?: {
    accepted?: number;
    ignored?: number;
    matches?: number;
    bytes?: number;
    stale?: boolean;
    error?: string | null;
  };
  summary?: {
    unique_before_aggregation?: number;
    final_count?: number;
    aggregate?: boolean;
    first_20?: string[];
    last_20?: string[];
  };
  coverage?: { exact: number; covered: number; outside: number; partial: number } | null;
  safety?: {
    ok?: boolean;
    warnings?: string[];
    max_prefixes?: number;
  };
  preview_relation?: "additive" | "replacement" | string;
  error?: string;
  time?: string;
};

export type ManualSourceResponse = {
  ok: boolean;
  name: string;
  enabled?: boolean;
  prefixes?: string[];
  manual_entries?: string[];
  time?: string;
};

export type ServiceResolveResponse = {
  ok: boolean;
  mode?: string;
  would_apply?: boolean;
  id?: string;
  title?: string;
  enabled?: boolean;
  provider_count?: number;
  final_count?: number;
  first_50?: string[];
  providers?: ServiceProvider[];
  errors?: string[];
  time?: string;
};

export type ServiceApplyPreviewResponse = {
  ok: boolean;
  change?: RouteExclusionsPreview["change"];
  widest_added?: string | null;
  blocked_reason?: string | null;
  preview_id: string;
  expires_in_seconds: number;
  dns?: { fresh: number; retained: number; fallback_domains: number; grace_seconds: number };
  time?: string;
  service_routes_enabled?: boolean;
  base?: { count?: number };
  services?: {
    route_count?: number;
    covered_by_base_count?: number;
    not_covered_by_base_count?: number;
  };
  current_advertised: { count: number };
  final: { count: number };
  diff_vs_current_advertised: {
    add_count: number;
    delete_count: number;
    attribute_count?: number;
    add_first_50?: string[];
    delete_first_50?: string[];
  };
};

export type ActivePage = "dashboard" | "sources" | "services" | "routes" | "communities" | "diagnostics" | "mikrotik" | "history" | "updates" | "settings";
