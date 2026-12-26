import * as React from 'react';
import { FileText, Image as ImageIcon, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/toast';
import { KV } from '@/components/bits';
import { fmtWhen } from '@/lib/format';
import { cn } from '@/lib/utils';
import { dueText, labError, openFile, POLL_MS, sizeText, type LabFields, type LabFile, type LabMessage } from '@/lib/lab-api';

/** Pieces shared by the office's case page and the page the outside lab opens. */

export function CaseFacts({ c, children }: { c: Pick<LabFields, 'item' | 'teeth' | 'shade' | 'due_date' | 'instructions'>; children?: [string, React.ReactNode][] }) {
  return (
    <>
      <KV rows={[['To make', c.item], ['Teeth', c.teeth || 'Not given'], ['Shade', c.shade || 'Not given'], ['Due back', dueText(c.due_date)], ...(children || [])]} />
      {c.instructions && <div className="mt-4 border-t pt-3"><div className="text-[12.5px] text-faint">Instructions</div><p className="mt-1 whitespace-pre-wrap break-words text-[14px]">{c.instructions}</p></div>}
    </>
  );
}

export function FileList({ files, getUrl, onRemove, empty }: { files: LabFile[]; getUrl: (id: string) => Promise<string>; onRemove?: (f: LabFile) => void; empty: string }) {
  const toast = useToast();
  if (!files.length) return <p className="text-[13px] text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
          {f.type === 'application/pdf' ? <FileText className="size-4 flex-none text-faint" /> : <ImageIcon className="size-4 flex-none text-faint" />}
          <button className="min-w-0 flex-1 text-left hover:underline" onClick={() => openFile(() => getUrl(f.id)).catch((e) => toast(labError(e), { error: true }))}>
            <span className="block truncate text-[14px] font-medium">{f.name}</span>
          </button>
          <span className="flex-none text-xs text-faint tabular">{sizeText(f.size)}</span>
          {onRemove && <Button variant="ghost" size="icon-xs" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f)}><X /></Button>}
        </li>
      ))}
    </ul>
  );
}

export function Messages({ messages, mine, names, onSend, placeholder }: {
  messages: LabMessage[]; mine: LabMessage['from']; names: Record<LabMessage['from'], string>; onSend: (text: string) => Promise<void>; placeholder: string;
}) {
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const toast = useToast();
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [messages.length]);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try { await onSend(text.trim()); setText(''); } catch (e) { toast(labError(e), { error: true }); }
    setBusy(false);
  };
  return (
    <>
      <div ref={box} className="max-h-[420px] space-y-3 overflow-y-auto" role="log" aria-label="Messages">
        {!messages.length && <p className="text-[13px] text-muted-foreground">No messages yet.</p>}
        {messages.map((m) => {
          const own = m.from === mine;
          return (
            <div key={m.id} className={cn('max-w-[85%]', own && 'ml-auto')}>
              <div className={cn('whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-[14px]', own ? 'bg-brand-soft' : 'bg-tile shadow-[inset_0_0_0_1px_var(--border)]')}>{m.text}</div>
              <div className={cn('mt-1 text-[11.5px] text-faint', own && 'text-right')}>{m.from === 'lab' ? m.by || names.lab : names.office}{own && m.from === 'office' && m.by ? `, ${m.by.split('@')[0]}` : ''}, {fmtWhen(m.at)}</div>
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex items-end gap-2">
        <Textarea value={text} maxLength={2000} rows={2} className="min-h-0 flex-1 resize-none" placeholder={placeholder} aria-label={placeholder} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        <Button disabled={!text.trim() || busy} onClick={send}><Send /> Send</Button>
      </div>
    </>
  );
}

/** Reloads the page's data when the other side changed something. */
export function useFresh(key: string | null, seen: string | undefined, version: () => Promise<{ updated_at: string }>, reload: () => void) {
  const now = React.useRef({ seen, version, reload }); now.current = { seen, version, reload };
  React.useEffect(() => {
    if (!key) return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const at = now.current;
      at.version().then((v) => { if (now.current.seen && v.updated_at !== now.current.seen) at.reload(); }).catch((e) => { if (e?.status === 401 || e?.status === 410) at.reload(); });
    }, POLL_MS);
    return () => clearInterval(t);
  }, [key]);
}
