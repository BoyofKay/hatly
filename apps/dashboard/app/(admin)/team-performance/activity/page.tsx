'use client';

import { Suspense } from 'react';
import { TeamPerformance } from '../../../../components/team/TeamPerformance';

export default function Page() {
  return <Suspense fallback={null}><TeamPerformance view="activity" /></Suspense>;
}
