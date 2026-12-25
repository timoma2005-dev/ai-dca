// 菜单 / 权限的纯函数模型（无 React、无网络），供侧边栏、移动底部导航、全局搜索与路由守卫共用。
// 菜单与权限以服务端 /api/sync/auth/me|menus 返回为准；这里只保留：
// - 内置 guest 兜底菜单（服务端不可达时，游客也能看到与种子一致的菜单）；
// - RBAC 管理的 tab 集合（这些 tab 必须有菜单权限才能进入）。
// 注意：客户端的 locked/perms 只用于展示，真正的拦截在服务端（auth check / cn-data / nginx auth_request）。

export const ROLE_LABELS = {
  guest: '游客',
  user: '普通用户',
  svip: '支持者',
  admin: '管理员',
  superadmin: '超级管理员',
};

// 与 services/auth/migrations/002-rbac.sql 种子保持一致。
const SEED_MENUS = [
  ['home', '首页', 'House', 'primary', 10, '查看投资概览与今日动态'],
  ['markets', '行情中心', 'LineChart', 'primary', 20, '浏览市场行情与关注标的'],
  ['shares', '份额新增', 'BarChart3', 'primary', 30, 'ETF 份额变化与申购限额跟踪'],
  ['holdings', '持仓总览', 'Wallet', 'primary', 40, '查看持仓分布与收益表现'],
  // 2026-11-17：交易计划下线（菜单停用，代码与用户数据保留，可在权限管理里重新启用）。
  ['fundSwitch', '基金切换', 'Shuffle', 'primary', 60, '切换定投目标基金，查看调仓方案'],
  ['notify', '通知管理', 'Bell', 'primary', 70, '管理消息推送与提醒设置'],
  ['articles', '文章', 'BookOpen', 'primary', 80, '基金科普指南与定投策略'],
  ['dataRepair', '数据修复', 'Wrench', 'primary', 90, '数据诊断与修复'],
  ['adminRadar', '雷达', 'Radar', 'admin', 120, '溢价雷达与溢价监控'],
  ['adminAuction', '竞价看板', 'Gavel', 'admin', 130, '纳指期指与 ETF 竞价行情'],
  ['adminRotator', '日内轮动', 'Repeat', 'admin', 135, '纳指 ETF 溢价偏离轮动（腾讯源实时）'],
  ['adminHongli', '红利低波', 'CandlestickChart', 'admin', 136, '红利低波全收益指数年线偏离看板与回测'],
  ['adminPullback', '回调助手', 'TrendingDown', 'admin', 137, '美股回调看板：恐贪、波动、估值与分批加仓'],
  ['adminRbac', '权限管理', 'ShieldCheck', 'admin', 140, '用户角色、菜单权限与审计日志'],
];

export const RBAC_MANAGED_TABS = new Set(SEED_MENUS.map(([key]) => key));

// 2026-12-15：全部功能对登录用户开放（services/auth/migrations/011-open-all.sql），不再有 VIP / SVIP 门槛；
// svip 角色只是「支持者」徽章。登录用户只剩管理功能锁着；游客可看首页 / 行情 / 文章 / 持仓 / 数据修复，其余需登录。
const USER_LOCKED = { adminHongli: 'superadmin', adminPullback: 'superadmin' };

const GUEST_OPEN = new Set(['home', 'markets', 'articles', 'holdings', 'dataRepair']);
const GUEST_LOCKED = new Set(['shares', 'fundSwitch', 'notify']);

function seedItem([key, label, icon, group, sort, subtitle], locked) {
  const requiredCode = locked ? USER_LOCKED[key] || 'user' : null;
  return {
    key, label, tab: key, icon, group, sort, subtitle, parentKey: null, locked,
    requiredRole: requiredCode ? { code: requiredCode, name: ROLE_LABELS[requiredCode] } : null,
    children: [],
  };
}

/** 服务端不可达时的游客兜底（与种子权限一致）。 */
export function buildGuestFallback() {
  const menus = SEED_MENUS
    .filter(([key]) => GUEST_OPEN.has(key) || GUEST_LOCKED.has(key))
    .map((row) => seedItem(row, GUEST_LOCKED.has(row[0])));
  const perms = [];
  for (const key of GUEST_OPEN) perms.push(`menu:${key}:view`, `menu:${key}:access`);
  for (const key of GUEST_LOCKED) perms.push(`menu:${key}:view`);
  return {
    loggedIn: false,
    username: '',
    roles: [],
    topRole: { code: 'guest', name: ROLE_LABELS.guest },
    menus,
    perms: perms.sort(),
    permVersion: 'guest-fallback',
    isAdmin: false,
    source: 'fallback',
  };
}


/**
 * 已登录但还拿不到服务端菜单时（首屏无缓存 / auth 服务暂不可达）的兜底：
 * 与线上 user 角色一致（除管理功能外全部可访问）；isAdmin 时全部可访问。
 * 只影响展示，服务端仍会拒绝越权请求。
 */
export function buildUserFallback({ isAdmin = false } = {}) {
  const menus = SEED_MENUS
    .filter(([key]) => isAdmin || key !== 'adminRbac')
    .map((row) => {
      const requiredCode = isAdmin ? null : USER_LOCKED[row[0]];
      const item = seedItem(row, Boolean(requiredCode));
      return item;
    });
  const perms = [];
  for (const item of menus) {
    perms.push(`menu:${item.key}:view`);
    if (!item.locked) perms.push(`menu:${item.key}:access`);
  }
  return {
    loggedIn: true,
    username: '',
    roles: [{ code: isAdmin ? 'admin' : 'user', name: isAdmin ? ROLE_LABELS.admin : ROLE_LABELS.user, expiresAt: null }],
    topRole: { code: isAdmin ? 'admin' : 'user', name: isAdmin ? ROLE_LABELS.admin : ROLE_LABELS.user },
    menus,
    perms: perms.sort(),
    permVersion: '',
    isAdmin,
    source: 'fallback',
  };
}

export function flattenMenus(menus = []) {
  const out = [];
  const walk = (items) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || !item.key) continue;
      out.push(item);
      walk(item.children);
    }
  };
  walk(menus);
  return out;
}

export function findMenu(menus, key) {
  return flattenMenus(menus).find((item) => item.key === key || item.tab === key) || null;
}

export function hasPerm(state, perm) {
  return Array.isArray(state?.perms) && state.perms.includes(perm);
}

export function canAccessMenu(state, key) {
  return hasPerm(state, `menu:${key}:access`);
}

/**
 * ?tab= 路由守卫：
 * - ok：可访问；
 * - login：游客访问需要登录的 tab（锁住的菜单或隐藏的受管 tab）→ 弹登录；
 * - forbidden：已登录但角色不足 → 403 页（仅管理员）。
 * 不受 RBAC 管理的 tab（例如旧的 strategy）一律 ok。
 */
export function evaluateTabAccess(state, tabKey) {
  const menu = findMenu(state?.menus, tabKey);
  const managed = RBAC_MANAGED_TABS.has(tabKey) || Boolean(menu);
  if (!managed) return { status: 'ok', menu: null, requiredRole: null };
  const loggedIn = Boolean(state?.loggedIn);
  if (menu && !menu.locked && canAccessMenu(state, menu.key)) return { status: 'ok', menu, requiredRole: null };
  if (canAccessMenu(state, tabKey)) return { status: 'ok', menu, requiredRole: null };
  const requiredRole = menu?.requiredRole || null;
  if (!loggedIn) return { status: 'login', menu, requiredRole: requiredRole || { code: 'user', name: ROLE_LABELS.user } };
  return { status: 'forbidden', menu, requiredRole };
}

/** 侧边栏分组：primary / admin（服务端 group 字段）。 */
/** 有权限的排在前面、锁定的排在后面，各自保持原有顺序（稳定分区）。 */
export function sortAccessibleFirst(items = []) {
  const list = Array.isArray(items) ? items : [];
  return [...list.filter((item) => !item?.locked), ...list.filter((item) => item?.locked)];
}

// 低频工具从侧边栏收进账号菜单（路由与权限不变）。
export const ACCOUNT_MENU_TABS = new Set(['dataRepair']);

export function splitSidebarMenus(menus = []) {
  const items = flattenMenus(menus).filter((item) => (!item.parentKey || !findMenu(menus, item.parentKey)) && !ACCOUNT_MENU_TABS.has(item.key));
  return {
    primary: sortAccessibleFirst(items.filter((item) => item.group !== 'admin')),
    admin: sortAccessibleFirst(items.filter((item) => item.group === 'admin')),
  };
}

export function requiredRoleLabel(requiredRole) {
  if (!requiredRole) return '更高权限';
  return requiredRole.name || ROLE_LABELS[requiredRole.code] || requiredRole.code;
}

const LOGIN_ONLY_ROLES = new Set(['', 'guest', 'user']);

/** 锁定菜单的短标签：只需登录的显示「需登录」，管理功能显示「仅管理员」。 */
export function lockLabelFor(requiredRole) {
  const code = requiredRole?.code || '';
  if (LOGIN_ONLY_ROLES.has(code)) return '需登录';
  if (code === 'admin' || code === 'superadmin') return '仅管理员';
  return `需${requiredRoleLabel(requiredRole)}`;
}

export function isAdminState(state) {
  if (state?.isAdmin) return true;
  const codes = (Array.isArray(state?.roles) ? state.roles : []).map((role) => role?.code);
  return codes.includes('admin') || codes.includes('superadmin');
}

/** 头像角标：支持者钻石、管理员盾牌（取最高角色）。 */
export function roleBadgeFor(topRole) {
  const code = topRole?.code || '';
  if (code === 'superadmin' || code === 'admin') return { kind: 'shield', label: ROLE_LABELS[code], tone: 'indigo' };
  if (code === 'svip') return { kind: 'diamond', label: ROLE_LABELS.svip, tone: 'violet' };
  return null;
}

const RING_TIERS = ['superadmin', 'admin', 'svip'];

/** 头像光圈等级（参考 Google 账号头像外圈）：支持者紫粉、管理员蓝、超级管理员四色；其余无光圈。 */
export function roleRingFor(topRole) {
  const code = topRole?.code || '';
  if (!RING_TIERS.includes(code)) return null;
  return { tier: code, label: topRole?.name || ROLE_LABELS[code] };
}
