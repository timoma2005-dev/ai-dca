// 打赏申请支持者徽章：收款码是静态的，无法自动确认到账。
// 用户打赏后留下付款昵称提交申请，管理员在权限管理里核对到账后发放 svip（显示名「支持者」，永久，不附带功能）。
import { RbacError, grantUserRole } from './rbacAdmin.js';

export const SUPPORTER_ROLE = 'svip';
const STATUSES = new Set(['pending', 'approved', 'rejected']);

function text(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function nowIso() {
  return new Date().toISOString();
}

function view(row) {
  if (!row) return null;
  return { id: row.id, payerName: row.payer_name, note: row.note, status: row.status, createdAt: row.created_at, handledAt: row.handled_at || null };
}

export function isSupporter(db, userId) {
  return Boolean(db.prepare('SELECT 1 FROM user_roles WHERE user_id = ? AND role_code = ? AND (expires_at IS NULL OR expires_at > ?)').get(userId, SUPPORTER_ROLE, nowIso()));
}

/** 用户自己的徽章状态与最近一次申请。 */
export function myTipClaim(db, userId) {
  const row = db.prepare('SELECT * FROM tip_claims WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
  return { supporter: isSupporter(db, userId), claim: view(row) };
}

/** 提交申请；已有待核对的申请时覆盖其内容，不重复建单。 */
export function submitTipClaim(db, userId, { payerName, note } = {}) {
  const name = text(payerName, 40);
  if (!name) throw new RbacError(400, '请填写付款时的昵称');
  if (isSupporter(db, userId)) return { supporter: true, claim: null };
  const memo = text(note, 120);
  const pending = db.prepare("SELECT id FROM tip_claims WHERE user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").get(userId);
  if (pending) {
    db.prepare('UPDATE tip_claims SET payer_name = ?, note = ?, created_at = ? WHERE id = ?').run(name, memo, nowIso(), pending.id);
  } else {
    db.prepare("INSERT INTO tip_claims (user_id, payer_name, note, status, created_at) VALUES (?, ?, ?, 'pending', ?)").run(userId, name, memo, nowIso());
  }
  return myTipClaim(db, userId);
}

export function listTipClaims(db, { status = 'pending', limit = 100 } = {}) {
  const wanted = STATUSES.has(status) ? status : '';
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = db.prepare(`SELECT c.*, u.username FROM tip_claims c LEFT JOIN users u ON u.id = c.user_id
    ${wanted ? 'WHERE c.status = ?' : ''} ORDER BY c.id DESC LIMIT ?`).all(...(wanted ? [wanted, max] : [max]));
  const pending = Number(db.prepare("SELECT COUNT(*) AS n FROM tip_claims WHERE status = 'pending'").get().n || 0);
  return {
    pending,
    claims: rows.map((row) => ({ ...view(row), userId: row.user_id, username: row.username || '', handledBy: row.handled_by || '' })),
  };
}

/** 管理员处理申请：approve 发放永久支持者徽章（走 grantUserRole，带审计与权限版本号），reject 只改状态。 */
export function resolveTipClaim(db, access, id, action) {
  const claim = db.prepare('SELECT * FROM tip_claims WHERE id = ?').get(Number(id) || 0);
  if (!claim) throw new RbacError(404, '申请不存在');
  if (claim.status !== 'pending') throw new RbacError(409, '该申请已处理');
  if (action !== 'approve' && action !== 'reject') throw new RbacError(400, 'action 只能是 approve 或 reject');
  const granted = action === 'approve' ? grantUserRole(db, access, { userId: claim.user_id, role: SUPPORTER_ROLE, expiresAt: null }) : null;
  db.prepare('UPDATE tip_claims SET status = ?, handled_at = ?, handled_by = ? WHERE id = ?')
    .run(action === 'approve' ? 'approved' : 'rejected', nowIso(), access?.user?.username || '', claim.id);
  return { claim: view(db.prepare('SELECT * FROM tip_claims WHERE id = ?').get(claim.id)), granted };
}
