import { useEffect, useRef, useState } from "react";
import { Download, Pause, Play, Shield } from "lucide-react";
import { LinkerPanel } from "@/components/desk/LinkerPanel";
import { VenuesPanel } from "@/components/desk/VenuesPanel";
import {
  LAW,
  SPECS,
  TFS,
  applyLiveTicks,
  drawdownOf,
  equityOf,
  flattenAll,
  getInitial,
  isSavedDesk,
  journalCsv,
  money,
  normalizeDesk,
  px,
  resetHalt,
  resumeRehearsal,
  seriesFor,
  setFocus,
  setSpider,
  spiderName,
  step,
  toggleArm,
  unrealizedOf,
  votesCsv,
  type BallotRow,
  type Bar,
  type DeskState,
  type Family,
  type MeshLine,
  type Position,
  type Regime,
  type SymbolId,
  type Tf,
} from "@/lib/swarm/engine";
import { BOOK } from "@/lib/swarm/book";
import { EVOLVED } from "@/lib/swarm/evolved";
import {
  emptyDraft,
  fetchLinkMesh,
  fetchQuotes,
  handVenues,
  loadPublicDraft,
  postIntent,
  probeStatus,
  savePublicDraft,
  type LinkMesh,
  type LinkStatus,
  type VenueDraft,
} from "@/lib/swarm/link";

const STORE_KEY = "hive-controller-v1";

type View = "book" | "venues" | "linker" | "mesh";

function feedLabel(feed: DeskState["feed"], link: LinkStatus | null) {
  if (feed !== "live") return "Rehearsal tape";
  const sources = link?.sources ?? [];
  const mt = sources.includes("mt4") || sources.includes("mt5");
  if (sources.includes("ig") && mt) return "Live · IG + MetaTrader";
  if (sources.includes("ig")) return "Live · IG";
  if (mt) return "Live · MetaTrader";
  return "Live quotes";
}

function regimeCopy(r: Regime): string {
  if (r === "freefall") return "Free-fall";
  if (r === "nervous") return "Nervous";
  if (r === "ranging") return "Ranging";
  return "Calm";
}

function regimeTone(r: Regime): string {
  if (r === "freefall") return "text-down";
  if (r === "nervous") return "text-warn";
  return "text-muted";
}

function sideWord(dir: number): string {
  if (dir > 0) return "Buy";
  if (dir < 0) return "Sell";
  return "Veto";
}

function downloadText(name: string, text: string) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function Desk() {
  const [desk, setDesk] = useState<DeskState>(getInitial);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);
  const [family, setFamily] = useState<"all" | Family>("all");
  const [readsOnly, setReadsOnly] = useState(false);
  const [view, setView] = useState<View>("book");
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [draft, setDraft] = useState<VenueDraft>(emptyDraft);
  const [notice, setNotice] = useState("");
  const [relay, setRelay] = useState("");
  const [holdLive, setHoldLive] = useState(false);
  const [terminalMesh, setTerminalMesh] = useState<LinkMesh[]>([]);
  const primed = useRef(false);
  const known = useRef<Set<string>>(new Set());
  const linked = useRef(false);

  useEffect(() => {
    linked.current = !!link;
  }, [link]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isSavedDesk(parsed)) setDesk(normalizeDesk(parsed));
      }
    } catch {
      /* keep the seeded book */
    }
    setDraft(loadPublicDraft());
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready || !running) return;
    const ms = speed === 1 ? 120 : speed === 2 ? 60 : 30;
    const id = window.setInterval(() => setDesk((d) => step(d)), ms);
    return () => window.clearInterval(id);
  }, [ready, running, speed]);

  useEffect(() => {
    if (!ready || desk.barClock % 10 !== 0) return;
    localStorage.setItem(STORE_KEY, JSON.stringify(desk));
  }, [desk, ready]);

  useEffect(() => {
    if (!ready) return;
    if (view === "book" && !linked.current) return;
    let stop = false;
    const pull = async () => {
      const next = await probeStatus();
      if (stop) return;
      setLink(next);
      if (!next) return;
      const lines = await fetchLinkMesh();
      if (!stop && lines) setTerminalMesh(lines);
      if (!next.quotesLive || holdLive) return;
      const ticks = await fetchQuotes();
      if (!stop && ticks.length) setDesk((d) => applyLiveTicks(d, ticks));
    };
    void pull();
    const id = window.setInterval(() => void pull(), 500);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [ready, holdLive, view]);

  useEffect(() => {
    if (!ready) return;
    if (!primed.current) {
      for (const position of desk.positions) known.current.add(position.id);
      primed.current = true;
      return;
    }
    if (draft.execution === "paper" || !desk.account.armed || !link) return;
    const venue = draft.execution;
    if (!link.venues[venue].trade) return;
    for (const position of desk.positions) {
      if (known.current.has(position.id)) continue;
      known.current.add(position.id);
      void postIntent({
        symbol: position.symbol,
        dir: position.dir,
        sl: position.sl,
        tp: position.tp,
        score: position.score,
        spider: position.spiderId,
        venue,
      }).then((result) => {
        if (result) setRelay(result.reason);
      });
    }
  }, [ready, desk.positions, desk.account.armed, draft.execution, link]);

  async function saveLogins(launch?: "mt4" | "mt5") {
    savePublicDraft(draft);
    const result = await handVenues(draft, launch);
    setNotice(result.detail);
    if (!result.ok) return;
    setDraft({
      ...draft,
      ig: { ...draft.ig, password: "", apiKey: "" },
      mt4: { ...draft.mt4, password: "" },
      mt5: { ...draft.mt5, password: "" },
      extra: draft.extra.map((row) => ({ ...row, password: "" })),
    });
    setLink(await probeStatus());
  }

  const eq = equityOf(desk);
  const dd = drawdownOf(desk);
  const openPnl = unrealizedOf(desk);
  const day = desk.account.dayRealized + openPnl;
  const book = desk.books[desk.focus];
  const bars = seriesFor(book, desk.tf, true).slice(-80);
  const spiders = desk.spiders.filter((sp) => (family === "all" || sp.family === family) && (!readsOnly || sp.last));
  const withRead = desk.spiders.filter((sp) => sp.last).length;
  const picture = pictureOf(desk);

  return (
    <main className="min-h-dvh bg-bg text-fg">
      <header className="border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="mr-auto flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-md border border-line bg-surface text-fg">
              <Shield className="size-5" aria-hidden="true" />
            </span>
            <div>
              <div className="text-xs font-medium tracking-wide text-muted">{SPECS[BOOK].label}</div>
              <h1 className="text-lg font-semibold leading-tight tracking-tight">Controller</h1>
            </div>
            <span className="rounded-sm border border-line px-2 py-1 text-xs font-medium text-muted">
              {feedLabel(desk.feed, link)}
            </span>
          </div>
          <Metric label="Equity" value={money(eq)} />
          <Metric label="Day" value={money(day)} tone={day >= 0 ? "up" : "down"} />
          <Metric label="Aim" value={`£${LAW.dayTarget}`} />
          <Metric label="Open" value={money(openPnl)} tone={openPnl >= 0 ? "up" : "down"} />
          <Metric label="Positions" value={String(desk.positions.length)} />
          <Metric label="Drawdown" value={`${(dd * 100).toFixed(1)}%`} tone={dd >= 0.1 ? "down" : "flat"} />
          <Metric label="Session" value={`${desk.account.tradesToday}/${LAW.maxTradesPerDay}`} />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setDesk((d) => toggleArm(d))} className="h-11 rounded-sm bg-accent px-3 text-sm font-medium text-accent-fg">{desk.account.armed ? "Disarm" : "Arm"}</button>
            <button type="button" onClick={() => setRunning((v) => !v)} className="inline-flex h-11 items-center gap-2 rounded-sm border border-line bg-surface px-3 text-sm font-medium">{running ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}{running ? "Hold tape" : "Run tape"}</button>
            <button type="button" onClick={() => setDesk((d) => flattenAll(d))} className="h-11 rounded-sm border border-line bg-surface px-3 text-sm font-medium">Flatten</button>
            {desk.feed === "live" && (<button type="button" onClick={() => { setHoldLive(true); setDesk((d) => resumeRehearsal(d)); }} className="h-11 rounded-sm border border-line bg-surface px-3 text-sm font-medium">Rehearsal</button>)}
            {holdLive && (<button type="button" onClick={() => setHoldLive(false)} className="h-11 rounded-sm border border-line bg-surface px-3 text-sm font-medium">Take live quotes</button>)}
          </div>
        </div>
        {desk.account.halted && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface px-3 py-2 text-sm">
            <span className="font-medium text-down">Halted</span>
            <span className="text-muted">{desk.account.haltReason}</span>
            {desk.account.haltKind === "drawdown" && (<button type="button" onClick={() => setDesk((d) => resetHalt(d))} className="h-11 rounded-sm border border-line px-3 text-sm font-medium">Reset watermark</button>)}
          </div>
        )}
      </header>
      {EVOLVED.asOf && (<p className="border-b border-line px-4 py-2 text-xs text-muted">{EVOLVED.blurb}</p>)}
      <nav className="flex gap-2 overflow-x-auto border-b border-line px-4 py-2">
        {([["book", "Book"],["venues", "Logins"],["linker", "Linker"],["mesh", "Swarm"]] as const).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setView(id)} className={"h-11 shrink-0 rounded-sm border px-3 text-sm " + (view === id ? "border-accent bg-accent text-accent-fg" : "border-line bg-surface")}>{label}</button>
        ))}
      </nav>
      {relay && <p className="border-b border-line px-4 py-2 text-sm text-muted">{relay}</p>}
      {view === "venues" && <VenuesPanel draft={draft} setDraft={setDraft} status={link} notice={notice} onSave={(launch) => void saveLogins(launch)} />}
      {view === "linker" && <LinkerPanel status={link} />}
      {view === "mesh" && <MeshBoard desk={desk} terminal={terminalMesh} />}
      {view === "book" && (<><div className="desk-grid"><aside className="desk-panel flex flex-col gap-4 p-4"><div><h2 className="text-xs font-medium tracking-wide text-muted">Chart</h2><div className="mt-2 grid gap-2">{([BOOK] as SymbolId[]).map((id) => { const b = desk.books[id]; const active = desk.focus === id; return (<button key={id} type="button" onClick={() => setDesk((d) => setFocus(d, id, d.tf))} className={"rounded-md border px-3 py-3 text-left " + (active ? "border-accent bg-surface-2" : "border-line bg-surface")}><div className="flex items-baseline justify-between gap-2"><span className="text-sm font-medium">{SPECS[id].label}</span><span className="font-mono text-sm tabular-nums">{px(id, b.price)}</span></div><div className="mt-1 flex items-center justify-between text-xs text-muted"><span>{id}</span><span className={regimeTone(b.regime)}>{regimeCopy(b.regime)}</span></div></button>); })}</div></div><div><h2 className="text-xs font-medium tracking-wide text-muted">Timeframe</h2><div className="mt-2 flex flex-wrap gap-2">{TFS.map((tf) => (<button key={tf} type="button" onClick={() => setDesk((d) => setFocus(d, d.focus, tf))} className={"h-11 min-w-11 rounded-sm border px-2 font-mono text-xs " + (desk.tf === tf ? "border-accent bg-accent text-accent-fg" : "border-line bg-surface text-fg")}>{tf}</button>))}</div></div><div className="rounded-md border border-line bg-surface p-3"><h2 className="text-sm font-medium">Controller law</h2><p className="mt-1 text-sm text-muted">Spiders vote. Only this EA opens, sizes, stops, or flattens. They cannot raise these caps.</p><ul className="mt-3 grid gap-1 font-mono text-xs text-muted tabular-nums"><li>£1 a scalp, closed flat if it is not green</li><li>Stop opening after £100 is banked today</li><li>Scratch if price goes against the fill</li><li>Out within a minute if it has not paid</li><li>London 08:00–16:30, Monday to Friday</li><li>As many as the pounds can carry</li><li>3% daily loss lock</li><li>15% drawdown halt</li><li>Gold and US oil only</li></ul></div><div className="flex flex-wrap gap-2"><button type="button" onClick={() => downloadText("hive-journal.csv", journalCsv(desk))} className="inline-flex h-11 items-center gap-2 rounded-sm border border-line px-3 text-sm"><Download className="size-4" aria-hidden="true" />Journal</button><button type="button" onClick={() => downloadText("swarm_votes.csv", votesCsv(desk))} className="inline-flex h-11 items-center gap-2 rounded-sm border border-line px-3 text-sm"><Download className="size-4" aria-hidden="true" />Votes</button><a href="/ea/SwarmController.mq4" download className="inline-flex h-11 items-center gap-2 rounded-sm border border-line px-3 text-sm"><Download className="size-4" aria-hidden="true" />EA source</a></div></aside></div></>)}</main>);
}
