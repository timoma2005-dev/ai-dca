import { useEffect, useRef } from 'react';
import { Check, Lock, LogIn, PlayCircle, ShieldAlert } from 'lucide-react';
import { requiredRoleLabel } from '../../app/rbac/menuModel.js';
import { demoQuotaText } from '../../app/demo/demoQuotaText.js';

/** 功能介绍要点：points 数组每条一行；兼容旧的 pitch 字符串。 */
function DemoPoints({ demo, tone }) {
  const points = Array.isArray(demo?.points) ? demo.points.filter(Boolean) : demo?.pitch ? [demo.pitch] : [];
  if (!points.length) return null;
  return (
    <ul className="mx-auto mt-3 w-fit max-w-xs space-y-2 text-left text-sm font-medium leading-6 text-slate-700" data-testid="access-guard-points">
      {points.map((point) => (
        <li key={point} className="flex items-start gap-2">
          <Check className={`mt-1 h-4 w-4 shrink-0 ${tone}`} aria-hidden="true" />
          <span className="min-w-0 break-words">{point}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 路由守卫页：
 * - status=login：游客访问需要登录的页面，展示登录入口（首次渲染自动弹一次登录框）；
 * - status=forbidden：仅管理员可访问（2026-12-15 起其余功能登录即可用）。
 */
export function AccessGuardPage({ status, requiredRole, menuLabel = '', username = '', onLogin, onBack, demo = null, onDemo, autoPromptLogin = true }) {
  const promptedRef = useRef(false);
  useEffect(() => {
    if (status !== 'login' || !autoPromptLogin || promptedRef.current) return;
    promptedRef.current = true;
    onLogin?.();
  }, [status, autoPromptLogin, onLogin]);

  const roleLabel = requiredRoleLabel(requiredRole);
  const isLogin = status === 'login';
  const Icon = isLogin ? Lock : ShieldAlert;
  const target = menuLabel ? `「${menuLabel}」` : '此功能';

  return (
    <section
      className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center px-6 py-12 text-center"
      role="alert"
      data-testid={isLogin ? 'access-guard-login' : 'access-guard-forbidden'}
    >
      <span className={`inline-flex h-14 w-14 items-center justify-center rounded-2xl ${isLogin ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-100 text-slate-500'}`}>
        <Icon className="h-7 w-7" aria-hidden="true" />
      </span>
      {isLogin ? (
        <>
          <h2 className="mt-4 text-lg font-bold text-slate-900">登录后即可使用{target}</h2>
          <DemoPoints demo={demo} tone="text-indigo-500" />
          <p className="mt-4 text-sm leading-6 text-slate-500" data-testid="access-guard-signup-note">
            <span className="block font-semibold text-indigo-600">免费注册即可使用全部功能</span>
            <span className="block">数据存在账号里，换设备也能接着用</span>
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            {demo && onDemo ? (
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-xl border border-indigo-200 bg-white px-4 py-2.5 text-sm font-bold text-indigo-700 shadow-sm hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => onDemo()}
                disabled={demo.remaining <= 0}
                data-testid="access-guard-demo"
              >
                <PlayCircle className="h-4 w-4" aria-hidden="true" />
                体验一下
              </button>
            ) : null}
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700"
              onClick={() => onLogin?.()}
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              登录 / 注册
            </button>
          </div>
          {demo && !demo.unlimited ? <p className="mt-3 text-xs text-slate-400" data-testid="access-guard-quota">{demoQuotaText(demo)}</p> : null}
          {demo?.retainedUntil ? <p className="mt-1 text-xs font-medium text-amber-700" data-testid="access-guard-retained">演示内容保留至 {new Date(demo.retainedUntil).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })}，注册后自动带入账号</p> : null}
        </>
      ) : (
        <>
          <div className="mt-4 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">403</div>
          <h2 className="mt-1 text-lg font-bold text-slate-900">仅{roleLabel}可访问</h2>
          <p className="mt-2 text-sm leading-6 text-slate-500">{target}仅对{roleLabel}开放。</p>
        </>
      )}
      {onBack ? (
        <button type="button" className="mt-3 text-sm font-semibold text-slate-500 hover:text-slate-800" onClick={onBack}>
          返回首页
        </button>
      ) : null}
    </section>
  );
}
