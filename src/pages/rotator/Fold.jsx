import { useEffect, useState } from 'react';
import { foldOpen } from './fold.js';

// 自动展开/收起；手动点过以后，到下一个时段切换前都按手动的来
export function useFold(key) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 30000);
    return () => clearInterval(t);
  }, []);
  const auto = foldOpen(key, now);
  const [manual, setManual] = useState(null);
  const open = manual && manual.auto === auto ? manual.open : auto;
  return { open, toggle: () => setManual({ auto, open: !open }) };
}

export function FoldLine({ title, summary, onOpen, tone = '' }) {
  return (
    <button type="button" onClick={onOpen} aria-expanded="false" className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm sm:px-4 ${tone || 'border-border bg-card'}`}>
      <span className="shrink-0 font-medium">{title}</span>
      <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">展开 ▾</span>
    </button>
  );
}

export function FoldClose({ onClose }) {
  return (
    <div className="mt-1 flex justify-end">
      <button type="button" onClick={onClose} aria-expanded="true" className="text-xs text-muted-foreground">收起 ▴</button>
    </div>
  );
}
