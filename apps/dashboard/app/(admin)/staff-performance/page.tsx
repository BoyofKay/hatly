import { redirect } from 'next/navigation';

/** Old address of Team performance (it is now its own sidebar module). */
export default function OldTeamPage() {
  redirect('/team-performance');
}
