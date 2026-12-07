import { LitElement, html, css, nothing } from "lit";
import "./charts.js";
import {
  PERIODS,
  CATEGORIES,
  periodRange,
  shiftAnchor,
  periodLabel,
  fmtEur,
  fmtKwh,
  fmtPct,
} from "./util.js";

const DOMAIN = "energiekostenaufstellung";
const USER_DATA_KEY = `${DOMAIN}_display`;

class EkdOverview extends LitElement {
  static properties = {
    hass: { attribute: false },
    _period: { state: true },
    _anchor: { state: true },
    _report: { state: true },
    _error: { state: true },
    _loading: { state: true },
    _display: { state: true },
    _collapsed: { state: true },
  };

  constructor() {
    super();
    this._period = "month";
    this._anchor = new Date();
    this._display = null;
    this._collapsed = new Set();
    this._loading = false;
  }

  connectedCallback() {
    super.connectedCallback();
    this._loadUserDisplay().then(() => this.refresh());
    this._timer = setInterval(() => {
      if (this._report?.period?.is_current) this.refresh();
    }, 5 * 60 * 1000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this._timer);
  }

  async _loadUserDisplay() {
    try {
      const res = await this.hass.callWS({ type: "frontend/get_user_data", key: USER_DATA_KEY });
      if (res?.value) {
        this._display = res.value.display ?? null;
        if (res.value.period) this._period = res.value.period;
      }
    } catch (e) {
      /* ohne Benutzerdaten weiter */
    }
  }

  _saveUserDisplay() {
    this.hass
      .callWS({
        type: "frontend/set_user_data",
        key: USER_DATA_KEY,
        value: { display: this._display, period: this._period },
      })
      .catch(() => {});
  }

  get _effectiveDisplay() {
    const base = this._display ?? this._report?.display ?? { gross: true, breakdown: true, projection: false };
    return { charts: true, chartUnit: "eur", ...base };
  }

  async refresh() {
    const { start, end } = periodRange(this._period, this._anchor);
    this._loading = true;
    try {
      const bucket = { day: "hour", week: "day", month: "day", year: "month" }[this._period];
      this._report = await this.hass.callWS({
        type: `${DOMAIN}/report`,
        start: start.toISOString(),
        end: end.toISOString(),
        bucket,
      });
      this._error = null;
    } catch (e) {
      this._error = e?.message || String(e);
    } finally {
      this._loading = false;
    }
  }

  _setPeriod(id) {
    this._period = id;
    this._anchor = new Date();
    this._saveUserDisplay();
    this.refresh();
  }

  _shift(dir) {
    this._anchor = shiftAnchor(this._period, this._anchor, dir);
    this.refresh();
  }

  _today() {
    this._anchor = new Date();
    this.refresh();
  }

  _setChartUnit(unit) {
    this._display = { ...this._effectiveDisplay, chartUnit: unit };
    this._saveUserDisplay();
  }

  // Unterste Zähler + nicht aufgeteilter Rest von Obereinträgen:
  // so zählt nichts doppelt (Obereintrag = Summe seiner Teile + Rest).
  _leaves(r) {
    const out = [];
    for (const d of r.devices) {
      if (!d.children?.length) {
        out.push({ stat_id: d.stat_id, name: d.name, color: d.color, cost: d.cost, projection: d.projection });
      } else if (d.remainder) {
        out.push({
          stat_id: `${d.stat_id}#rest`,
          remainderOf: d.stat_id,
          name: `${d.name} – nicht aufgeteilt`,
          color: d.color,
          cost: d.remainder,
          projection: d.remainder_projection,
        });
      }
    }
    return out;
  }

  _renderCharts() {
    const r = this._report;
    const s = r.series;
    if (!s) return nothing;
    const disp = this._effectiveDisplay;
    const unit = disp.chartUnit;
    const idx = unit === "kwh" ? 2 : disp.gross ? 0 : 1;
    const REST = "#7a7a7a";
    const FIX = "#4a4a4a";
    const leaves = this._leaves(r);
    const stacks = leaves.map((l) => ({
      name: l.name,
      color: l.color,
      values: ((l.remainderOf ? s.remainders?.[l.remainderOf] : s.devices[l.stat_id]) || []).map((v) => v[idx]),
    }));
    stacks.push({ name: "Nicht erfasst", color: REST, values: s.rest.map((v) => v[idx]) });

    const val = (c) => (unit === "kwh" ? c.kwh : disp.gross ? c.gross : c.net);
    const items = leaves.map((l) => ({ name: l.name, color: l.color, value: val(l.cost) }));
    const money = (c) => (disp.gross ? c.gross : c.net);
    const fixed = r.fixed.reduce((a, l) => a + (disp.gross ? l.gross : l.net), 0);
    const donut = [
      ...leaves.map((l) => ({ name: l.name, color: l.color, value: money(l.cost) })),
      { name: "Nicht erfasst", color: REST, value: Math.max(0, money(r.rest.cost)) },
      { name: "Fixkosten", color: FIX, value: fixed },
    ];
    const tUnit = unit === "kwh" ? "Verbrauch" : disp.gross ? "Kosten brutto" : "Kosten netto";
    return html`
      <div class="card chart">
        <div class="chead">
          <h3>Verlauf · ${tUnit}</h3>
          <div class="seg small">
            <button class=${unit === "eur" ? "on" : ""} @click=${() => this._setChartUnit("eur")}>€</button>
            <button class=${unit === "kwh" ? "on" : ""} @click=${() => this._setChartUnit("kwh")}>kWh</button>
          </div>
        </div>
        <ekd-stacked-chart .keys=${s.keys} .bucket=${s.bucket} .stacks=${stacks} .unit=${unit}></ekd-stacked-chart>
      </div>
      <div class="grid2">
        <div class="card chart">
          <h3>Aufteilung ${disp.gross ? "brutto" : "netto"}</h3>
          <ekd-donut .segments=${donut} unit="eur" label="inkl. Fixkosten"></ekd-donut>
        </div>
        <div class="card chart">
          <h3>Geräte-Vergleich · ${tUnit}</h3>
          <ekd-hbars .items=${items} .unit=${unit}></ekd-hbars>
        </div>
      </div>
    `;
  }

  _toggle(key) {
    this._display = { ...this._effectiveDisplay, [key]: !this._effectiveDisplay[key] };
    this._saveUserDisplay();
  }

  _toggleGroup(name) {
    const s = new Set(this._collapsed);
    s.has(name) ? s.delete(name) : s.add(name);
    this._collapsed = s;
  }

  // --- Werte je nach Netto/Brutto ---------------------------------------
  _val(cost, gross) {
    if (!cost) return null;
    return gross ? cost.gross : cost.net;
  }

  _cells(cost, gross, breakdown) {
    if (!breakdown) return nothing;
    return html`
      ${CATEGORIES.map((c) => html`<td class="num">${cost && cost[`net_${c.id}`] != null ? fmtEur(cost[`net_${c.id}`]) : ""}</td>`)}
      ${gross ? html`<td class="num">${fmtEur(cost ? cost.vat : null)}</td>` : nothing}
    `;
  }

  _fixedAsCost(line) {
    // Fixkosten-Zeile in das Format der variablen Kosten bringen
    const c = { kwh: null, net: line.net, vat: line.vat, gross: line.gross };
    for (const cat of CATEGORIES) c[`net_${cat.id}`] = cat.id === line.category ? line.net : null;
    return c;
  }

  _sumCosts(list) {
    const out = { kwh: 0, net: 0, vat: 0, gross: 0 };
    for (const cat of CATEGORIES) out[`net_${cat.id}`] = 0;
    for (const c of list) {
      if (!c) continue;
      for (const k of Object.keys(out)) out[k] += c[k] ?? 0;
    }
    return out;
  }

  _row({ name, color, cost, projection, share, cls = "", disp, indent = false, kwh = true, onClick }) {
    const { gross, breakdown, projection: showProj } = disp;
    const showProjCol = showProj && this._report.period.is_current;
    return html`
      <tr class=${cls} @click=${onClick ?? nothing}>
        <td class=${indent ? "name indent" : "name"}>
          ${color ? html`<span class="dot" style="background:${color}"></span>` : nothing}${name}
        </td>
        <td class="num">${kwh && cost?.kwh != null ? fmtKwh(cost.kwh) : ""}</td>
        ${this._cells(cost, gross, breakdown)}
        <td class="num strong">${fmtEur(this._val(cost, gross))}</td>
        <td class="share">
          ${share != null
            ? html`<div class="bar"><div style="width:${Math.max(0, Math.min(1, share)) * 100}%;background:${color || "var(--primary-color)"}"></div></div>
                <span>${fmtPct(share)}</span>`
            : nothing}
        </td>
        ${showProjCol ? html`<td class="num">${projection ? fmtEur(this._val(projection, gross)) : ""}</td>` : nothing}
      </tr>
    `;
  }

  _deviceRows(d, byId, ctx) {
    const { share, disp, grouped, gross, depth } = ctx;
    const kids = (d.children || []).map((id) => byId.get(id)).filter(Boolean);
    if (!kids.length) {
      return this._row({
        name: d.name, color: d.color, cost: d.cost, projection: d.projection,
        share: share(d.cost), disp, indent: grouped || depth > 0, cls: depth > 0 ? `child lvl${Math.min(depth, 3)}` : "",
      });
    }
    const key = `dev:${d.stat_id}`;
    const open = !this._collapsed.has(key);
    const sortVal = (x) => this._val(x.cost, gross) || 0;
    kids.sort((a, b) => sortVal(b) - sortVal(a));
    return html`
      ${this._row({
        name: html`<span class="chev">${open ? "▾" : "▸"}</span>${d.name}`,
        color: d.color, cost: d.cost, projection: d.projection, share: share(d.cost), disp,
        indent: grouped || depth > 0, cls: `parent${depth > 0 ? ` child lvl${Math.min(depth, 3)}` : ""}`,
        onClick: () => this._toggleGroup(key),
      })}
      ${open
        ? html`${kids.map((k) => this._deviceRows(k, byId, { ...ctx, depth: depth + 1 }))}
            ${d.remainder
              ? this._row({
                  name: "nicht aufgeteilt", cost: d.remainder, projection: d.remainder_projection,
                  share: share(d.remainder), disp, indent: true, cls: `child rest lvl${Math.min(depth + 1, 3)}`,
                })
              : nothing}`
        : nothing}
    `;
  }

  _renderTable() {
    const r = this._report;
    const disp = this._effectiveDisplay;
    const { gross, breakdown, projection } = disp;
    const showProjCol = projection && r.period.is_current;
    const totalVal = this._val(r.total.cost, gross) || 0;
    const share = (cost) => (totalVal > 0 ? (this._val(cost, gross) || 0) / totalVal : null);

    // Gruppen bilden – nur oberste Ebene; Unterzähler hängen an ihrem Obereintrag
    const byId = new Map(r.devices.map((d) => [d.stat_id, d]));
    const groups = new Map();
    for (const d of r.devices) {
      if (d.parent && byId.has(d.parent)) continue;
      const g = d.group || "";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(d);
    }
    const sortVal = (d) => this._val(d.cost, gross) || 0;
    const groupList = [...groups.entries()].map(([name, devs]) => ({
      name,
      devs: devs.sort((a, b) => sortVal(b) - sortVal(a)),
      cost: this._sumCosts(devs.map((d) => d.cost)),
      projection: showProjCol ? this._sumCosts(devs.map((d) => d.projection)) : null,
    }));
    groupList.sort((a, b) => {
      if (a.name === "Ohne Gruppe") return 1;
      if (b.name === "Ohne Gruppe") return -1;
      return this._val(b.cost, gross) - this._val(a.cost, gross);
    });
    const grouped = groupList.length > 1 || (groupList.length === 1 && groupList[0].name !== "");

    const fixedCost = this._sumCosts(r.fixed.map((l) => this._fixedAsCost(l)));
    const fixedProj = showProjCol
      ? this._sumCosts(r.fixed.map((l) => (l.projection ? this._fixedAsCost({ ...l, ...l.projection }) : null)))
      : null;
    const sum = this._sumCosts([r.total.cost, fixedCost]);
    sum.kwh = r.total.cost.kwh;
    const sumProj = showProjCol ? this._sumCosts([r.total.projection, fixedProj]) : null;
    if (sumProj) sumProj.kwh = r.total.projection?.kwh ?? null;

    return html`
      <table>
        <thead>
          <tr>
            <th class="name">Gerät</th>
            <th class="num">Verbrauch</th>
            ${breakdown
              ? html`${CATEGORIES.map((c) => html`<th class="num">${c.label}</th>`)}${gross ? html`<th class="num">USt</th>` : nothing}`
              : nothing}
            <th class="num">${gross ? "Gesamt brutto" : "Gesamt netto"}</th>
            <th class="share">Anteil</th>
            ${showProjCol ? html`<th class="num">Hochrechnung</th>` : nothing}
          </tr>
        </thead>
        <tbody>
          ${groupList.map(
            (g) => html`
              ${grouped
                ? this._row({
                    name: html`<span class="chev">${this._collapsed.has(g.name) ? "▸" : "▾"}</span>${g.name}`,
                    cost: g.cost,
                    projection: g.projection,
                    share: share(g.cost),
                    cls: "group",
                    disp,
                    onClick: () => this._toggleGroup(g.name),
                  })
                : nothing}
              ${this._collapsed.has(g.name)
                ? nothing
                : g.devs.map((d) => this._deviceRows(d, byId, { share, disp, grouped, gross, depth: 0 }))}
            `
          )}
          ${this._row({
            name: "Nicht erfasst",
            color: "var(--disabled-text-color, #888)",
            cost: r.rest.cost,
            projection: r.rest.projection,
            share: share(r.rest.cost),
            cls: "rest",
            disp,
          })}
          ${this._row({
            name: "Variable Kosten gesamt",
            cost: r.total.cost,
            projection: r.total.projection,
            cls: "subtotal",
            disp,
          })}
          <tr class="section"><td colspan="20">Fixkosten (unabhängig vom Verbrauch)</td></tr>
          ${r.fixed.length === 0
            ? html`<tr><td class="name indent muted" colspan="20">Keine Fixkosten im Tarif hinterlegt</td></tr>`
            : r.fixed.map((l) =>
                this._row({
                  name: l.name,
                  cost: this._fixedAsCost(l),
                  projection: l.projection ? this._fixedAsCost({ ...l, ...l.projection }) : null,
                  disp,
                  indent: true,
                  kwh: false,
                })
              )}
          ${this._row({ name: "Fixkosten gesamt", cost: fixedCost, projection: fixedProj, cls: "subtotal", disp, kwh: false })}
          ${this._row({ name: "Summe", cost: sum, projection: sumProj, cls: "total", disp })}
        </tbody>
      </table>
    `;
  }

  render() {
    const { start, end } = periodRange(this._period, this._anchor);
    const disp = this._effectiveDisplay;
    const r = this._report;
    return html`
      <div class="toolbar">
        <div class="seg">
          ${PERIODS.map(
            (p) => html`<button class=${p.id === this._period ? "on" : ""} @click=${() => this._setPeriod(p.id)}>${p.label}</button>`
          )}
        </div>
        <div class="nav">
          <button class="icon" title="Zurück" @click=${() => this._shift(-1)}>‹</button>
          <span class="label">${periodLabel(this._period, start, end)}</span>
          <button class="icon" title="Weiter" @click=${() => this._shift(1)}>›</button>
          <button @click=${this._today}>Heute</button>
        </div>
      </div>
      <div class="toolbar">
        <div class="seg">
          <button class=${!disp.gross ? "on" : ""} @click=${() => disp.gross && this._toggle("gross")}>Netto</button>
          <button class=${disp.gross ? "on" : ""} @click=${() => !disp.gross && this._toggle("gross")}>Brutto</button>
        </div>
        <label><input type="checkbox" .checked=${disp.breakdown} @change=${() => this._toggle("breakdown")} /> Aufschlüsselung</label>
        <label><input type="checkbox" .checked=${disp.projection} @change=${() => this._toggle("projection")} /> Hochrechnung</label>
        <label><input type="checkbox" .checked=${disp.charts} @change=${() => this._toggle("charts")} /> Diagramme</label>
        ${this._loading ? html`<span class="muted">lädt …</span>` : nothing}
      </div>
      ${this._error ? html`<div class="warn">Fehler: ${this._error}</div>` : nothing}
      ${r?.warnings?.map((w) => html`<div class="warn">${w}</div>`)}
      ${r && disp.charts ? this._renderCharts() : nothing}
      ${r ? html`<div class="card">${this._renderTable()}</div>` : nothing}
      ${r && disp.projection && !r.period.is_current
        ? html`<div class="muted small">Hochrechnung gibt es nur für den laufenden Zeitraum.</div>`
        : nothing}
      ${r?.ignored?.length
        ? html`<div class="muted small">Ignoriert: ${r.ignored.map((d) => d.name).join(", ")}</div>`
        : nothing}
    `;
  }

  static styles = css`
    :host { display: block; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 12px 20px; align-items: center; margin-bottom: 12px; }
    .seg { display: inline-flex; border: 1px solid var(--divider-color); border-radius: 18px; overflow: hidden; }
    .seg button { border: none; border-radius: 0; }
    button {
      background: transparent; color: var(--primary-text-color); border: 1px solid var(--divider-color);
      border-radius: 18px; padding: 6px 14px; font: inherit; cursor: pointer;
    }
    button.on { background: var(--primary-color); color: var(--text-primary-color, #fff); }
    button.icon { font-size: 20px; line-height: 1; padding: 2px 12px; }
    .nav { display: flex; align-items: center; gap: 8px; }
    .label { min-width: 190px; text-align: center; font-weight: 500; }
    label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    .card {
      background: var(--card-background-color); border-radius: var(--ha-card-border-radius, 12px);
      border: 1px solid var(--divider-color); overflow-x: auto; margin-bottom: 16px;
    }
    .card.chart { padding: 12px 16px 14px; overflow: visible; }
    .card h3 { margin: 0 0 10px; font-size: 16px; font-weight: 500; }
    .chead { display: flex; align-items: center; justify-content: space-between; }
    .chead h3 { margin: 0; }
    .seg.small button { padding: 3px 12px; }
    .grid2 { display: grid; grid-template-columns: minmax(300px, 1fr) 2fr; gap: 16px; }
    .grid2 .card { margin-bottom: 16px; }
    @media (max-width: 900px) { .grid2 { grid-template-columns: 1fr; } }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { padding: 8px 12px; border-bottom: 1px solid var(--divider-color); white-space: nowrap; }
    th { text-align: left; font-weight: 500; color: var(--secondary-text-color); }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .strong { font-weight: 500; }
    .name.indent { padding-left: 32px; }
    .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 8px; }
    .chev { display: inline-block; width: 16px; color: var(--secondary-text-color); }
    tr.group { cursor: pointer; background: var(--secondary-background-color); font-weight: 500; }
    tr.rest td.name { font-style: italic; }
    tr.parent { cursor: pointer; }
    tr.parent td.name { font-weight: 500; }
    tr.child.lvl1 td.name { padding-left: 52px; }
    tr.child.lvl2 td.name { padding-left: 72px; }
    tr.child.lvl3 td.name { padding-left: 92px; }
    tr.child td { color: var(--secondary-text-color); }
    tr.subtotal td { font-weight: 500; border-top: 2px solid var(--divider-color); }
    tr.total td { font-weight: 700; border-top: 3px double var(--divider-color); font-size: 15px; }
    tr.section td { color: var(--secondary-text-color); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; padding-top: 18px; }
    .share { min-width: 140px; }
    .share .bar { display: inline-block; width: 80px; height: 8px; background: var(--divider-color); border-radius: 4px; overflow: hidden; vertical-align: middle; margin-right: 8px; }
    .share .bar div { height: 100%; }
    .share span { font-size: 12px; color: var(--secondary-text-color); }
    .warn { background: var(--warning-color, #ffa600); color: #000; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; }
    .muted { color: var(--secondary-text-color); }
    .small { font-size: 12px; margin-top: 8px; }
  `;
}

if (!customElements.get("ekd-overview")) customElements.define("ekd-overview", EkdOverview);
