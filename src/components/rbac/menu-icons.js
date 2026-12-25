import {
  BarChart3,
  CandlestickChart,
  TrendingDown,
  Bell,
  BookOpen,
  FlaskConical,
  Gavel,
  House,
  LayoutGrid,
  LineChart,
  ListChecks,
  Radar,
  Repeat,
  ShieldCheck,
  Shuffle,
  Wallet,
  Wrench,
} from 'lucide-react';

// 服务端菜单的 icon 字段 → lucide 组件。未知名称按 key 兜底，再兜底为 LayoutGrid。
const ICONS_BY_NAME = {
  CandlestickChart,
  TrendingDown,
  House, LineChart, BarChart3, Wallet, ListChecks, Shuffle, Bell, BookOpen, Wrench, FlaskConical, Radar, Gavel, Repeat, ShieldCheck, LayoutGrid,
};

const ICONS_BY_KEY = {
  home: House,
  markets: LineChart,
  shares: BarChart3,
  holdings: Wallet,
  fundSwitch: Shuffle,
  notify: Bell,
  articles: BookOpen,
  dataRepair: Wrench,
  adminRadar: Radar,
  adminAuction: Gavel,
  adminRotator: Repeat,
  adminHongli: CandlestickChart,
  adminPullback: TrendingDown,
  adminRbac: ShieldCheck,
};

export function resolveMenuIcon(iconName = '', key = '') {
  return ICONS_BY_NAME[iconName] || ICONS_BY_KEY[key] || LayoutGrid;
}
