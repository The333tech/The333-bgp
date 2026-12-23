import { DataTable } from "../components/ui/DataTable";
import { motion } from "motion/react";
import { IconDownload } from "@tabler/icons-react";
import type { AuthState } from "../api/client";
import type { PortalData } from "../types/portal";
import { bgpView } from "../lib/status";
import { downloadAuthenticatedFile } from "../api/download";
import { formatRuUnit, formatCount } from "../lib/format";
import { InfoTip } from "../components/ui/Hints";
import { MetricCard } from "../components/ui/Cards";

type GobgpNeighborRow = {
  peer: string;
  asn: string;
  upDown: string;
  state: string;
  received: string;
  accepted: string;
};

export function parseGobgpNeighbor(raw?: string): GobgpNeighborRow[] {
  if (!raw) return [];

  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^\d+\.\d+\.\d+\.\d+\s+/.test(line))
    .map((line) => {
      const parts = line.replace(/\|/g, " ").split(/\s+/);
      const accepted = parts.at(-1) ?? "—";
      const received = parts.at(-2) ?? "—";
      const state = parts.at(-3) ?? "—";
      const upDown = parts.slice(2, Math.max(2, parts.length - 3)).join(" ") || "—";

      return {
        peer: parts[0] ?? "—",
        asn: parts[1] ?? "—",
        upDown,
        state,
        received,
        accepted
      };
    });
}

export function DiagnosticsPage({ data, auth }: { data: PortalData; auth: AuthState | null }) {
  const neighborRows = parseGobgpNeighbor(data.diagnostics?.gobgp_neighbor);
  const establishedNeighbors = neighborRows.filter((row) => bgpStateTone(row.state) === "ok").length;
  const advertisedCount = data.ready?.advertised_count ?? data.diagnostics?.advertised_routes_summary?.count ?? "—";
  const lastGoodCount = data.ready?.last_good_count ?? data.diagnostics?.last_good_routes_summary?.count ?? "—";
  const bgpCommunity = String(data.diagnostics?.safe_env?.BGP_COMMUNITY ?? "—");
  const gobgpTechnicalText = [
    "=== GoBGP global ===",
    data.diagnostics?.gobgp_global?.trim() || "Нет данных",
    "",
    "=== BGP neighbor: краткая сводка ===",
    data.diagnostics?.gobgp_neighbor?.trim() || "Нет данных",
    "",
    "=== BGP neighbor: подробности ===",
    data.diagnostics?.gobgp_neighbor_detail?.trim() || "Нет данных",
    "",
    "=== Целостность маршрутов ===",
    `GoBGP RIB: ${data.diagnostics?.gobgp_rib_count == null ? "нет данных" : formatCount(data.diagnostics.gobgp_rib_count)}`,
    `Опубликованный набор: ${typeof advertisedCount === "number" ? formatCount(advertisedCount) : advertisedCount}`,
    `Последний удачный набор: ${typeof lastGoodCount === "number" ? formatCount(lastGoodCount) : lastGoodCount}`,
    `Community: ${bgpCommunity}`,
  ].join("\n");
  const handleDownloadBundle = async () => {
    if (!auth) return;
    try {
      await downloadAuthenticatedFile("/api/diagnostics/bundle", auth, "the333-bgp-diagnostics.zip");
    } catch (error) {
      window.alert(`Не удалось скачать диагностику: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <motion.div className="dashboard" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <div className="compact-summary-grid">
        <MetricCard
          label="GoBGP"
          value={bgpView(data).label}
          note="Установленные / включённые BGP-сессии"
          tone={bgpView(data).healthy ? "ok" : "warn"}
        />
        <MetricCard
          label="Маршрутов в RIB"
          value={data.diagnostics?.gobgp_rib_count ?? "—"}
          note="gobgp global rib"
          tone="blue"
        />
        <MetricCard
          label="Источники"
          value={data.diagnostics?.sources_count ?? "—"}
          note="sources.json"
        />
        <MetricCard
          label="BGP-сессии"
          value={`${establishedNeighbors}/${neighborRows.length}`}
          note="установлено"
          tone={neighborRows.length > 0 && establishedNeighbors === neighborRows.length ? "ok" : "warn"}
        />
      </div>

      <div className="panel-grid diagnostics-grid">
        <div className="panel-card compact-panel">
          <div className="panel-title">
            <h2>BGP — входящие подключения</h2>
            <span className="pill">
              {formatRuUnit(neighborRows.length, "подключение", "подключения", "подключений")}
            </span>
          </div>

          <div className="panel-subtitle">«Отправлено» показывает данные GoBGP. На MikroTik отдельно проверьте приём после фильтра и активный маршрут до нужного IP. При смене пути существующее соединение может потребовать переподключения.</div>
          {neighborRows.length > 0 ? (
            <DataTable className="neighbor-table" label="Пиры GoBGP"
              columns={["Адрес", "ASN", "Время", "Состояние", "Отправлено", "Community"]}>
              {neighborRows.map((row) => (
                <tr key={`${row.peer}-${row.asn}`}>
                  <td><span className="mono-cell">{row.peer}</span></td>
                  <td>{row.asn}</td>
                  <td>{row.upDown}</td>
                  <td>
                    <span className={`bgp-state-badge ${bgpStateTone(row.state)}`}>
                      <span>{bgpStateLabel(row.state)}</span>
                      <InfoTip
                        label={`Состояние BGP-подключения ${row.peer}`}
                        text={bgpStateHelp(row)}
                      />
                    </span>
                  </td>
                  <td>{bgpStateTone(row.state) === "ok" ? advertisedCount : "—"}</td>
                  <td><span className="mono-cell">{bgpCommunity}</span></td>
                </tr>
              ))}
            </DataTable>
          ) : (
            <div className="code-box">{data.diagnostics?.gobgp_neighbor ?? "Нет данных"}</div>
          )}
        </div>

        <div className="panel-card compact-panel">
          <div className="panel-title">
            <h2>Безопасные ENV</h2>
            <span className="pill">только чтение</span>
          </div>

          <div className="key-value-grid env-key-value-grid">
            {Object.entries(data.diagnostics?.safe_env ?? {}).map(([key, value]) => (
              <div className="key-value-row env-key-value-row" key={key}>
                <span title={key}>{key}</span>
                <strong title={String(value)}>{String(value)}</strong>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="panel-card compact-panel raw-diagnostics">
        <div className="panel-title">
          <div>
            <h2>Техническая диагностика GoBGP</h2>
            <div className="panel-subtitle">
              Параметры процесса, подробности BGP-соседа, таймеры, capabilities, статистика сообщений и сверка маршрутных наборов.
            </div>
          </div>
          <button className="small-action-button" type="button" onClick={() => void handleDownloadBundle()}>
            <IconDownload size={15} stroke={2.2} />
            Диагностика ZIP
          </button>
        </div>
        <div className="code-box">{gobgpTechnicalText}</div>
      </div>
    </motion.div>
  );
}

function bgpStateLabel(state: string): string {
  const normalized = state.toLowerCase();

  if (normalized.includes("establ")) return "Подключено";
  if (normalized.startsWith("connect") || normalized.startsWith("active")) return "Подключается";
  if (normalized.startsWith("idle")) return "Ожидает";
  if (normalized.includes("error") || normalized.includes("fail") || normalized.includes("cease")) return "Ошибка";

  return "Неизвестно";
}

function bgpStateTone(state: string): "ok" | "warn" | "bad" {
  const normalized = state.toLowerCase();

  if (normalized.includes("establ")) return "ok";
  if (normalized.startsWith("connect") || normalized.startsWith("active") || normalized.startsWith("idle")) return "warn";
  return "bad";
}

function bgpStateHelp(row: GobgpNeighborRow): string {
  const label = bgpStateLabel(row.state);

  if (label === "Подключено") {
    return `BGP-подключение установлено:
1. Удалённый адрес: ${row.peer};
2. ASN: ${row.asn};
3. Время состояния: ${row.upDown};
4. Сырой статус GoBGP: ${row.state}.`;
  }

  if (label === "Подключается") {
    return `BGP-подключение ещё устанавливается:
1. Удалённый адрес: ${row.peer};
2. ASN: ${row.asn};
3. Сырой статус GoBGP: ${row.state};
4. Если состояние долго не меняется, проверь доступность peer и параметры BGP.`;
  }

  if (label === "Ожидает") {
    return `BGP-подключение сейчас в ожидании:
1. Удалённый адрес: ${row.peer};
2. ASN: ${row.asn};
3. Сырой статус GoBGP: ${row.state};
4. Это может быть нормально при перезапуске, но плохо, если состояние постоянное.`;
  }

  return `Ошибка или неизвестное состояние BGP:
1. Удалённый адрес: ${row.peer};
2. ASN: ${row.asn};
3. Сырой статус GoBGP: ${row.state};
4. Подробный raw output смотри ниже в блоке GoBGP.`;
}
