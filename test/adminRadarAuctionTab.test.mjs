import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_TAB_ORDER, LEGACY_TAB_REDIRECTS, PRIMARY_TAB_META, createPageLinks, getAdminTabs, isWorkspaceGroup } from '../src/app/screens.js';
import { SCENARIOS } from '../src/app/scenarios.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const readSource = (relativePath) => fs.readFileSync(path.resolve(testDir, '..', relativePath), 'utf8');
const radarSource = readSource('src/pages/AdminRadarExperience.jsx');
const auctionSource = readSource('src/pages/AdminAuctionExperience.jsx');
const workspaceSource = readSource('src/pages/WorkspacePage.jsx');
const menuIconsSource = readSource('src/components/rbac/menu-icons.js');

test('radar tab is retired; auction is the first admin tab', () => {
  assert.deepEqual(ADMIN_TAB_ORDER, ['adminAuction', 'adminRotator', 'adminHongli', 'adminPullback', 'adminRbac']);
  assert.equal(PRIMARY_TAB_META.adminRadar, undefined);
  assert.deepEqual(PRIMARY_TAB_META.adminAuction, { label: '竞价看板', hrefKey: 'adminAuction', adminOnly: true });
  assert.equal(isWorkspaceGroup('adminAuction'), true);
  assert.deepEqual(SCENARIOS.stock.visibleTabs.slice(-ADMIN_TAB_ORDER.length), ADMIN_TAB_ORDER);
});

test('auction links point to the workspace in both page directories', () => {
  for (const [inPagesDir, href] of [[false, './home.html?tab=adminAuction'], [true, '../home.html?tab=adminAuction']]) {
    const links = createPageLinks({ inPagesDir });
    assert.equal(links.adminAuction, href);
    assert.deepEqual(getAdminTabs(links).find((tab) => tab.key === 'adminAuction'), { key: 'adminAuction', label: '竞价看板', href });
  }
});

test('workspace registers the auction title, menu icon and lazy admin panel', () => {
  assert.match(workspaceSource, /const WORKSPACE_TITLES = \{[^}]*adminAuction: '竞价看板'/);
  // 图标改由服务端菜单 icon 字段 + menu-icons 映射决定。
  assert.match(menuIconsSource, /adminAuction: Gavel/);
  assert.match(workspaceSource, /icon: resolveMenuIcon\(menu\.icon, menu\.key\)/);
  assert.match(workspaceSource, /const AdminAuctionExperience = lazy\(\(\) => import\('\.\/AdminAuctionExperience\.jsx'\)\);/);
  assert.match(workspaceSource, /case 'adminAuction':\s*return <AdminAuctionExperience \{\.\.\.sharedProps\} \/>;/);
});

test('legacy ?tab=adminRadar redirects to shares; workspace no longer renders the radar panel', () => {
  assert.deepEqual(LEGACY_TAB_REDIRECTS.adminRadar, { tab: 'shares' });
  assert.doesNotMatch(workspaceSource, /case 'adminRadar'|AdminRadarExperience/);
});

test('radar is a single panel without shares, auction or hash tabs; gated by RBAC menu permission', () => {
  assert.doesNotMatch(radarSource, /份额新增|SharesExperience|PageTabs|AuctionBoardPanel|竞价看板|getRadarTabFromHash|hashchange|activeTab|useState|useEffect/);
  assert.match(radarSource, /import \{ canAccessMenuFromSession, isAnalyticsAdmin \} from '\.\.\/app\/analytics\.js';/);
  assert.match(radarSource, /const demo = useDemoActive\(\);/);
  assert.match(radarSource, /if \(!isAnalyticsAdmin\(session\) && !canAccessMenuFromSession\(session, 'adminRadar'\) && !demo\) \{\s*return <p[^>]*>当前账号没有雷达权限（需要 \{roleLabel\}）。<\/p>;/);
  assert.match(radarSource, /<div className="mx-auto max-w-6xl min-w-0 p-4">\s*<RadarPanel session=\{session\} \/>\s*<\/div>/);
  assert.equal(fs.existsSync(path.resolve(testDir, '../src/pages/radar/AuctionBoardPanel.jsx')), false);
});

test('auction iframe embeds the static board eagerly with an accessible title', () => {
  assert.match(auctionSource, /export default function AdminAuctionExperience\(\)/);
  assert.match(auctionSource, /<section\b[^>]*aria-label="竞价看板"/);
  assert.match(auctionSource, /<iframe\b[^>]*title="纳指期指与ETF竞价看板"[^>]*src=\{demo \? AUCTION_BOARD_DEMO_SRC : AUCTION_BOARD_SRC\}[^>]*loading="eager"/);
  assert.match(auctionSource, /export const AUCTION_BOARD_SRC = '\/auction-board\.html';/);
  assert.match(auctionSource, /referrerPolicy="strict-origin-when-cross-origin"/);
});

test('auction panel keeps the full-height iframe container classes', () => {
  // 文章页在 batch2 改为按内容自适应高度；竞价看板继续使用原来的固定高度容器。
  const expected = {
    section: 'h-[calc(100vh-10rem)] min-h-[560px] w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm sm:h-[calc(100vh-8rem)] sm:min-h-[640px]',
    iframe: 'h-full w-full border-0',
  };
  for (const element of ['section', 'iframe']) {
    const classPattern = new RegExp(`<${element}\\b[^>]*className="([^"]+)"`);
    const actual = auctionSource.match(classPattern);
    assert.ok(actual);
    assert.equal(actual[1], expected[element], `${element} classes stay stable`);
  }
});

test('public auction board exists with the supplied title', () => {
  const htmlPath = path.resolve(testDir, '../public/auction-board.html');
  assert.equal(fs.existsSync(htmlPath), true);
  assert.match(fs.readFileSync(htmlPath, 'utf8'), /<title>纳指期指与ETF竞价看板<\/title>/);
});

test('auction panel pushes account holdings to the iframe via same-origin postMessage', () => {
  assert.match(auctionSource, /import \{ readLedgerState \} from '\.\.\/app\/holdingsLedger\.js';/);
  assert.match(auctionSource, /import \{ getActiveHoldingCodeList \} from '\.\.\/app\/holdingsLedgerCore\.js';/);
  assert.match(auctionSource, /import \{ pullHoldingTransactions \} from '\.\.\/app\/holdingTransactionsSync\.js';/);
  assert.match(auctionSource, /await pullHoldingTransactions\(\{ session \}\)/);
  assert.match(auctionSource, /type: 'ai-dca-auction-held', codes, rounds: readAuctionRounds\(codes\)/);
  assert.match(auctionSource, /switchPairId/);
  assert.match(auctionSource, /'ai-dca-auction-ready'/);
  assert.match(auctionSource, /window\.location\.origin/);
  assert.match(auctionSource, /onLoad=\{pushHeld\}/);
});

test('static board takes holdings from the parent and halts by status', () => {
  const html = fs.readFileSync(path.resolve(testDir, '../public/auction-board.html'), 'utf8');
  assert.match(html, /m\.type !== "ai-dca-auction-held"/);
  assert.match(html, /ev\.origin !== location\.origin/);
  assert.match(html, /按账户持仓自动识别/);
  assert.match(html, /\(st\.k === 1 \|\| st\.k === 2\) && t < 34200 && r\.prem != null && r\.prem > S\.haltThr/);
  assert.doesNotMatch(html, /S\.haltUntil\[/);
});

test('static board is a responsive PC/app layout with buy zone and settings', () => {
  const html = fs.readFileSync(path.resolve(testDir, '../public/auction-board.html'), 'utf8');
  assert.match(html, /<meta name="viewport"[^>]*width=device-width/);
  assert.match(html, /@media \(max-width:760px\)/);
  for (const id of ['act-h', 'act-flow', 'act-axis', 'act-stats', 'nq-spark', 'hold-name', 'etf-body', 'mseg', 'ov-det', 'log', 'thr', 'lo', 'halt-thr']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /function inZone\(r\) \{ return r\.dev != null && !r\.halt && r\.dev <= -S\.thr && r\.dev >= -S\.lo; \}/);
  assert.match(html, /m\.rounds/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com/);
});

test('quant tab is removed: no menu, no meta, legacy ?tab=adminQuant redirects home', () => {
  assert.equal(PRIMARY_TAB_META.adminQuant, undefined);
  assert.equal(SCENARIOS.stock.visibleTabs.includes('adminQuant'), false);
  assert.doesNotMatch(workspaceSource, /AdminQuantExperience/);
  assert.doesNotMatch(menuIconsSource, /adminQuant/);
});
