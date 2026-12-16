// Orthographic drawings for the map and the setup assistant. States live in the HTML labels.
export type Device = "source" | "processor" | "core" | "router";

function Plate({ y, ports = false }: { y: number; ports?: boolean }) {
  return <g transform={`translate(0 ${y})`}>
    <path d="M12 41 60 17 108 41 60 65Z" fill="var(--top)" />
    <path d="M12 41v12l48 24V65Z" fill="var(--face)" />
    <path d="M60 65v12l48-24V41Z" fill="var(--side)" />
    {ports ? Array.from({ length: 5 }, (_, i) =>
      <path key={i} d="M0 0v5l5 2.5v-5Z" transform={`translate(${18+i*7} ${47+i*3.5})`} fill="#0c1218" />)
      : <path d="m18 48 10 5m5 2.5 2 1m3 1.5 2 1" strokeWidth="2" />}
    <path d="m74 61 24-12m-24 15 24-12" opacity=".6" />
  </g>;
}

export function NetworkGlyph({ kind }: { kind: Device }) {
  return <svg aria-hidden="true" focusable="false" className={`network-glyph device-${kind}`} viewBox="0 0 120 104"
    fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round">
    <path d="m5 72 55-27 55 27-55 27Z" opacity=".35" strokeDasharray="2 4" />
    {kind === "source" && <>
      {[62, 42, 22].map(y => <g key={y} transform={`translate(0 ${y})`}>
        <path d="M24 0v15a36 16 0 0 0 72 0V0" fill="var(--side)" />
        <path d="M24 0v15a36 16 0 0 0 36 16V14" fill="var(--face)" stroke="none" />
        <path d="M24 0v15a36 16 0 0 0 72 0V0" />
        <ellipse cx="60" rx="36" ry="16" fill="var(--top)" />
        <path d="m31 17 2 1m3 1.5 2 1" strokeWidth="2" />
        <path d="m68 23 14-3" />
      </g>)}
      <ellipse cx="60" cy="22" rx="26" ry="10" strokeDasharray="2 3" />
      <ellipse cx="60" cy="22" rx="12" ry="5" fill="var(--face)" />
    </>}
    {kind === "processor" && <>
      <Plate y={12} />
      <g transform="matrix(1 .5 -1 .5 60 5)">
        <path d="M23 23H73V73H23Z" fill="var(--side)" />
        <path d="M31 31H65V65H31Z" fill="var(--top)" />
        {[28,36,44,52,60,68].map(n => <path key={n} d={`M${n} 23V12M${n} 73V84M23 ${n}H12M73 ${n}H84`} />)}
        <path d="M42 54v-9l7-7m-7 12h10l4-4" strokeWidth="2" />
        <circle cx="42" cy="56" r="2" /><circle cx="51" cy="36" r="2" /><circle cx="58" cy="44" r="2" />
      </g>
    </>}
    {kind === "core" && <>
      <Plate y={18} /><Plate y={2} /><Plate y={-14} ports />
      <path d="m39 27 21-10 21 10-21 10Z" fill="var(--side)" />
      <path d="m48 28 12-6 12 6m-20 2 8-4 8 4m-12 2 4-2 4 2" />
    </>}
    {kind === "router" && <>
      <Plate y={15} ports />
      <path d="M23 49V15c0-3 4-3 4 0v34q-2 2-4 0Zm70 0V15c0-3 4-3 4 0v34q-2 2-4 0Z" fill="var(--face)" />
      <g transform="matrix(1 .5 -1 .5 60 56)" strokeWidth="2">
        <path d="M-20 0h40m-7-7 7 7-7 7m-26 0-7-7 7-7M0-20v40m-7-7 7 7 7-7m0-26-7-7-7 7" />
      </g>
    </>}
  </svg>;
}
