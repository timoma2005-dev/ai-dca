export const PROJECT_ID = '4075224789216868860';
export const PROJECT_TITLE = '美股策略助手';

// 主 tab 顺序与元数据：所有页面都通过 WorkspacePage（侧边栏 + ?tab=）展示。
// 菜单可见性 / 锁定 / 顺序以服务端 RBAC 菜单为准（src/app/rbac/*）；这里只保留 key → 链接 / 标题的本地映射。
export const DEFAULT_WORKSPACE_TAB = 'home';
export const PRIMARY_TAB_ORDER = ['home', 'markets', 'shares', 'holdings', 'fundSwitch', 'notify', 'articles', 'dataRepair'];
// 2026-12-01：数据修复挪进账号菜单，不在主导航里显示。
const NAV_HIDDEN_TABS = new Set(['dataRepair']);
export const ADMIN_TAB_ORDER = ['adminRadar', 'adminAuction', 'adminRotator', 'adminHongli', 'adminPullback', 'adminRbac'];

export const PRIMARY_TAB_META = {
  home: { label: '首页', hrefKey: 'home' },
  fundSwitch: { label: '基金切换', hrefKey: 'fundSwitch' },
  markets: { label: '行情中心', hrefKey: 'markets' },
  shares: { label: '份额新增', hrefKey: 'shares' },
  holdings: { label: '持仓总览', hrefKey: 'holdings' },
  notify: { label: '通知管理', hrefKey: 'notify' },
  articles: { label: '文章', hrefKey: 'articles' },
  dataRepair: { label: '数据修复', hrefKey: 'dataRepair' },
  adminRadar: { label: '雷达', hrefKey: 'adminRadar', adminOnly: true },
  adminAuction: { label: '竞价看板', hrefKey: 'adminAuction', adminOnly: true },
  adminRotator: { label: '日内轮动', hrefKey: 'adminRotator', adminOnly: true },
  adminHongli: { label: '红利低波', hrefKey: 'adminHongli', adminOnly: true },
  adminPullback: { label: '回调助手', hrefKey: 'adminPullback', adminOnly: true },
  adminRbac: { label: '权限管理', hrefKey: 'adminRbac', adminOnly: true }
};

export const WORKSPACE_TAB_META = { ...PRIMARY_TAB_META };

// 历史独立页继续映射到现有主 tab；home 已恢复为真实首页。
export const LEGACY_TAB_REDIRECTS = {
  dca: { tab: DEFAULT_WORKSPACE_TAB },
  tradePlans: { tab: DEFAULT_WORKSPACE_TAB },
  quant: { tab: DEFAULT_WORKSPACE_TAB },
  adminQuant: { tab: DEFAULT_WORKSPACE_TAB },
  'quant:v2': { tab: DEFAULT_WORKSPACE_TAB },
  'quant:funds': { tab: DEFAULT_WORKSPACE_TAB },
  'quant:fills': { tab: DEFAULT_WORKSPACE_TAB },
  'quant:etf': { tab: DEFAULT_WORKSPACE_TAB }
};

export function createPageLinks({ inPagesDir = false } = {}) {
  const homeHref = inPagesDir ? '../home.html' : './home.html';
  return {
    home: homeHref,
    fundSwitch: `${homeHref}?tab=fundSwitch`,
    markets: `${homeHref}?tab=markets`,
    shares: `${homeHref}?tab=shares`,
    holdings: `${homeHref}?tab=holdings`,
    notify: `${homeHref}?tab=notify`,
    articles: `${homeHref}?tab=articles`,
    dataRepair: `${homeHref}?tab=dataRepair`,
    adminRadar: `${homeHref}?tab=adminRadar`,
    adminAuction: `${homeHref}?tab=adminAuction`,
    adminRotator: `${homeHref}?tab=adminRotator`,
    adminHongli: `${homeHref}?tab=adminHongli`,
    adminPullback: `${homeHref}?tab=adminPullback`,
    adminRbac: `${homeHref}?tab=adminRbac`,
    accumEdit: homeHref,
    addLevel: homeHref,
    catalog: homeHref
  };
}

export function getPrimaryTabs(links) {
  return PRIMARY_TAB_ORDER.filter((key) => !NAV_HIDDEN_TABS.has(key)).map((key) => ({ key, label: PRIMARY_TAB_META[key].label, href: links[PRIMARY_TAB_META[key].hrefKey] }));
}

export function getAdminTabs(links) {
  return ADMIN_TAB_ORDER.map((key) => ({ key, label: PRIMARY_TAB_META[key].label, href: links[PRIMARY_TAB_META[key].hrefKey] }));
}

export function isWorkspaceGroup(group = '') {
  return PRIMARY_TAB_ORDER.includes(group) || ADMIN_TAB_ORDER.includes(group);
}
