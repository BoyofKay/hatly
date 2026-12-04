import { redirect } from 'next/navigation';

/** PD-022 D: merged into Results & alerts. Old links keep working. */
export default function Page() {
  redirect('/promotions/results?tab=results');
}
