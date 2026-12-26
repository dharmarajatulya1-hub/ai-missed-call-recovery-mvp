import { useApp, type View } from '@/lib/store';
import { Card, LinkBtn, Page, PageHead } from '@/components/dash';
import { UsagePanel } from './Usage';

/** Svaraa admins only: every office, what we have built but keep off, and what the calls cost. The server checks admin on each call. */
export function AdminPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { offices, office, setOffice } = useApp();
  const kept: [string, View | null][] = [['Campaigns', 'outreach'], ['Insurance checks', 'insurance'], ['Integrations', 'integrations'], ['Workflows', null]];
  return (
    <Page>
      <PageHead title="Svaraa admin" />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title="Offices" count={offices.length} className="pb-2">
          <ul className="divide-y">{offices.map((o) => (
            <li key={o.id} className="flex items-center gap-3 py-3"><span className="min-w-0 flex-1"><span className="block truncate font-medium">{o.name}</span><span className="text-muted-foreground">{o.booking_mode === 'live' ? 'Books into the schedule' : 'Takes requests'}</span></span>
              {o.id === office.id ? <span className="text-muted-foreground">Open now</span> : <LinkBtn onClick={() => { setOffice(o.id); go('today'); }}>Open</LinkBtn>}</li>))}</ul>
        </Card>
        <Card title="Hidden from offices" className="pb-2">
          <ul className="divide-y">{kept.map(([l, v]) => <li key={l} className="flex items-center gap-3 py-3"><span className="flex-1 font-medium">{l}</span>{v ? <LinkBtn onClick={() => go(v)}>Open</LinkBtn> : <span className="text-muted-foreground">Not built yet</span>}</li>)}</ul>
        </Card>
      </div>
      <div className="mt-8"><UsagePanel /></div>
    </Page>
  );
}
