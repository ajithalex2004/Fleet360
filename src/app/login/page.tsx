import LoginPageClient from './LoginPageClient';
import { resolveMobileLoginSurface } from '@/lib/auth/post-login-redirect';

export const dynamic = 'force-dynamic';

type SearchParamsInput = Promise<Record<string, string | string[] | undefined>>;

function pickFirst(val: string | string[] | undefined): string | null {
  if (Array.isArray(val)) return val[0] ?? null;
  return typeof val === 'string' ? val : null;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: SearchParamsInput;
}) {
  const params = searchParams ? await searchParams : {};
  const nextParam = pickFirst(params.next);
  const appParam = pickFirst(params.app);
  const initialSurface = resolveMobileLoginSurface({ nextParam, appParam });

  return (
    <LoginPageClient
      initialSurface={initialSurface}
      initialNext={nextParam}
    />
  );
}
