'use client';
/**
 * Redirect — the ER Dispatch Board has moved to the Incident & Emergency Response System module.
 *
 * Ambulance operations are incident-driven: every call creates a patient record,
 * hospital handover, and MOHAP/DHA compliance trail. They belong alongside that
 * clinical data, not in a generic commercial-transport Command Centre.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';

export default function AmbulanceDispatchRedirect() {
  const router = useRouter();

  useEffect(() => {
    const t = setTimeout(() => router.replace('/incidents/ambulance/dispatch'), 1500);
    return () => clearTimeout(t);
  }, [router]);

  return (
    <div className="flex flex-col items-center justify-center h-full gap-6 text-center py-20">
      <span className="text-6xl">🚑</span>
      <div className="space-y-2">
        <h2 className="text-xl font-bold text-[var(--text-main)]">ER Dispatch Board has moved</h2>
        <p className="text-[var(--text-muted)] text-sm max-w-sm">
          The ER Dispatch Board is now part of the{' '}
          <strong className="text-red-400">Incident & Emergency Response System</strong> module,
          where clinical records, compliance trails, and dispatch are co-located.
        </p>
      </div>
      <div className="flex items-center gap-2 text-[var(--text-faint)] text-sm">
        <span className="w-4 h-4 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
        Redirecting…
      </div>
      <Link href="/incidents/ambulance/dispatch"
        className="px-6 py-3 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 text-white font-bold text-sm hover:opacity-90 transition-all">
        Go Now →
      </Link>
    </div>
  );
}
