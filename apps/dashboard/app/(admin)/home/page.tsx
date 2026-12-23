'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { startPageFor } from '../../../lib/ui/start-page';
import { NAV } from '../../../components/shell/nav';
import { AdminOverview } from '../../../components/dashboard/AdminOverview';
import { usePermissions } from '../../../lib/ui/permissions';

/** Home is the analytics overview. Post-login routing is permission-aware; operations staff go to the one shared Workspace.
 * A direct Home link always opens the overview for operations/reporting staff rather than duplicating the board.
 */
export default function AdminHomePage() {
  const { can, loaded, role } = usePermissions();
  const router = useRouter();
  const [entry, setEntry] = useState<boolean | null>(null);
  useEffect(() => { setEntry(new URLSearchParams(window.location.search).get('start') === '1'); }, []);
  const start = loaded ? startPageFor({ role, can }, NAV) : null;
  const target = start === 'ops' && entry ? '/operations' : start?.startsWith('/') ? start : null;
  useEffect(() => {
    if (entry === null || !loaded) return;
    if (target) router.replace(target);
    else if (entry) router.replace('/home');
  }, [entry, loaded, target, router]);
  if (!loaded || entry === null || target) return <div data-testid="home-page" />;
  return <div data-testid="home-page"><AdminOverview /></div>;
}
