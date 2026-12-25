/** Speed-tuning helpers: natural turn timeline, MoC-style T horizons, speed breakpoints and the implemented action-bar effects. */

/** Action value of one full natural turn at the given SPD. */
export function naturalAv(spd: number): number {
  return spd > 0 ? 10000 / spd : Number.POSITIVE_INFINITY;
}

/** Cumulative AV at which a unit with constant SPD takes its 1st, 2nd, ... turn (up to maxAv). */
export function turnTimes(spd: number, maxAv: number): number[] {
  const av = naturalAv(spd);
  const out: number[] = [];
  if (!Number.isFinite(av)) return out;
  for (let k = 1; k * av <= maxAv + 1e-9; k++) out.push(k * av);
  return out;
}

/** MoC-style T of an action value: 0T covers the first 150 AV; each further 100 AV adds 1T. */
export function tOfAv(av: number): number {
  return av <= 150 ? 0 : Math.ceil((av - 150) / 100);
}

/** AV at which T ends (T = 0 → 150, T = 1 → 250, ...). */
export function avOfT(t: number): number {
  return 150 + 100 * t;
}

export interface SpeedBreakpointRow {
  t: number;
  av: number;
  /** Minimum SPD to take 1..maxActions natural turns inside `av`. */
  need: number[];
}

/** For each T horizon (0–maxT), the minimum SPD needed to take k natural turns inside it: SPD ≥ 10000·k / AV. */
export function speedBreakpoints(maxT = 3, maxActions = 4): SpeedBreakpointRow[] {
  const rows: SpeedBreakpointRow[] = [];
  for (let t = 0; t <= maxT; t++) {
    const av = avOfT(t);
    const need: number[] = [];
    for (let k = 1; k <= maxActions; k++) need.push(Math.ceil(((10000 * k) / av) * 100) / 100);
    rows.push({ t, av, need });
  }
  return rows;
}

export interface SpeedEffect {
  owner: string;
  kind: 'advance' | 'delay' | 'speed';
  trigger: string;
  value: string;
  target: string;
}

/** Every action-advance / delay / speed effect implemented in the kits, light cones and relic sets. */
export const SPEED_EFFECTS: SpeedEffect[] = [
  { owner: '布洛妮婭（戰技）', kind: 'advance', trigger: '對我方單體施放戰技', value: '行動提前 100%', target: '該目標（同時解 1 個負面、增傷）' },
  { owner: '布洛妮婭（天賦）', kind: 'advance', trigger: '施放普攻後', value: '行動提前 15%–30%', target: '布洛妮婭的下一次行動' },
  { owner: '布洛妮婭 E2', kind: 'speed', trigger: '戰技', value: '速度 +30%／1 回合', target: '戰技目標' },
  { owner: '希兒（戰技）', kind: 'speed', trigger: '施放戰技', value: '速度 +25%／2 回合（E2 可疊 2 層）', target: '自身' },
  { owner: '希兒（行跡 漣漪）', kind: 'advance', trigger: '施放普攻後', value: '行動提前 20%', target: '自身下一次行動' },
  { owner: '停雲（行跡 駐晴）', kind: 'speed', trigger: '施放戰技', value: '速度 +20%／1 回合', target: '自身' },
  { owner: '停雲 E1', kind: 'speed', trigger: '賜福目標施放終結技', value: '速度 +20%／1 回合', target: '賜福目標' },
  { owner: '艾絲妲（終結技）', kind: 'speed', trigger: '施放終結技', value: '速度 +36–50（固定值）／2 回合', target: '我方全體' },
  { owner: '丹恆（戰技）', kind: 'delay', trigger: '戰技暴擊', value: '目標速度 −12%（E6 −20%）／2 回合 ⇒ 等待中的行動條被拉長', target: '敵人' },
  { owner: '丹恆（行跡 絕影）', kind: 'speed', trigger: '攻擊後 50% 固定機率', value: '速度 +20%／2 回合', target: '自身' },
  { owner: '景元（神君）', kind: 'speed', trigger: '攻擊段數變化', value: '每多 1 段速度 +10（基礎 60）；行動後重置', target: '神君' },
  { owner: '三月七（終結技）', kind: 'delay', trigger: '凍結命中', value: '目標無法行動 1 回合', target: '敵人' },
  { owner: '弱點擊破（通用）', kind: 'delay', trigger: '敵人韌性歸零', value: '行動延後 25%', target: '被擊破的敵人' },
  { owner: '量子擊破', kind: 'delay', trigger: '量子屬性擊破', value: '額外延後 20%', target: '被擊破的敵人' },
  { owner: '虛數擊破', kind: 'delay', trigger: '虛數屬性擊破', value: '額外延後 30%＋速度 −10%／1 回合', target: '被擊破的敵人' },
  { owner: '遺器：生命的翁瓦克 2件', kind: 'advance', trigger: '戰鬥開始（速度 ≥120）', value: '行動提前 40%', target: '裝備者' },
  { owner: '遺器：晨昏交界的翔鷹 4件', kind: 'advance', trigger: '施放終結技後', value: '行動提前 25%', target: '裝備者' },
  { owner: '遺器：駭域漫遊的信使 4件', kind: 'speed', trigger: '施放終結技', value: '速度 +12%／1 回合', target: '我方全體' },
  { owner: '遺器：野穗伴行的快槍手 2件', kind: 'speed', trigger: '常駐', value: '速度 +6%', target: '裝備者' },
  { owner: '多階段 Boss 轉階段', kind: 'advance', trigger: '階段血條歸零', value: '立即行動（額外回合）＋韌性重置', target: '該 Boss 自身' },
];
