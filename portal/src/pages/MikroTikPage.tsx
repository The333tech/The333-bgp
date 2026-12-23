import { MikroTikAssistant } from "../components/MikroTikAssistant";
import type { PortalData } from "../types/portal";
import { parseGobgpNeighbor } from "./DiagnosticsPage";

export function MikroTikPage({ data }: { data: PortalData }) {
  const neighborRows = parseGobgpNeighbor(data.diagnostics?.gobgp_neighbor);
  const safeEnv = data.diagnostics?.safe_env ?? {};
  const serviceAs = String(safeEnv.LOCAL_AS ?? "64512");
  const configuredServiceIp = String(safeEnv.THE333_BIND_IP ?? "").trim();
  const serviceIp = configuredServiceIp && configuredServiceIp !== "0.0.0.0"
    ? configuredServiceIp
    : String(window.location.hostname || safeEnv.ROUTER_ID || safeEnv.BGP_NEXTHOP || "127.0.0.1");

  return (
    <MikroTikAssistant
      serviceIp={serviceIp}
      serviceAs={serviceAs}
      detectedRouterAs={neighborRows[0]?.asn || "65455"}
      detectedRouterId={neighborRows[0]?.peer || "192.168.1.1"}
      defaultCommunity={String(safeEnv.BGP_COMMUNITY ?? `${serviceAs}:500`)}
      peerMode={safeEnv.BGP_PEER_MODE === "multihop" ? "multihop" : "direct"}
      ttlSecurityEnabled={safeEnv.BGP_TTL_SECURITY_ENABLED === true}
      ttlSecurityMin={Number(safeEnv.BGP_TTL_SECURITY_MIN ?? 255)}
      tcpMd5Required={safeEnv.BGP_TCP_MD5_CONFIGURED === true}
    />
  );
}
