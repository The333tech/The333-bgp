import { useState } from "react";
import { IconArrowUpRight, IconChevronRight, IconTopologyBus } from "@tabler/icons-react";
import { NetworkGlyph, type Device } from "./NetworkGlyph";

type Target = "sources" | "services" | "routes" | "history" | "diagnostics";
type Item = {
  kind: Device;
  title: string;
  value: string;
  detail: string;
  target: Target;
  link: string;
  tone: "ok" | "warn" | "bad" | "unknown";
};

export function RouteMap({ items, navigate, summary, paused }: {
  items: Item[];
  navigate: (target: Target) => void;
  summary: string;
  paused: boolean;
}) {
  const [picked, setPicked] = useState<Device | null>(null);
  const selected = items.find(i => i.kind === picked)
    ?? items.find(i => i.tone === "bad") ?? items.find(i => i.tone !== "ok") ?? items[2];
  return <section className="route-atlas" aria-label="Схема публикации маршрутов">
    <div className="atlas-heading">
      <h2><IconTopologyBus size={20} /> Путь маршрутов</h2>
      <span>{summary}</span>
    </div>
    <div className="atlas-track">
      {items.map((item, index) => {
        const previous = items[index - 1];
        const connected = previous?.tone === "ok" && item.tone === "ok";
        return <div key={item.kind} className="atlas-stop">
          {previous && <div aria-hidden="true" className={`atlas-link ${connected ? "connected" : ""}`}>
            <i /><IconChevronRight size={15} stroke={2.25} />
          </div>}
          <button type="button" className="atlas-node" aria-pressed={selected === item}
            aria-controls="stage-detail" onClick={() => setPicked(item.kind)}>
            <NetworkGlyph kind={item.kind} />
            <span className="atlas-label"><i className={`signal ${item.tone}`} />{item.title}</span>
            <strong>{item.value}</strong>
          </button>
        </div>;
      })}
    </div>
    <div className="atlas-detail" id="stage-detail">
      <span aria-live="polite"><b>{selected.title}</b>{selected.detail}</span>
      <button type="button" onClick={() => navigate(selected.target)}>{selected.link}<IconArrowUpRight size={16} /></button>
    </div>
    {paused && <div className="atlas-stop-note">Публикация приостановлена. Маршруты в таблице не означают, что они передаются пирам.</div>}
  </section>;
}
