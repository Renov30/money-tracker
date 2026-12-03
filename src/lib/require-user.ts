import { cookies } from 'next/headers';
import { db } from '@/lib/db';

export async function requireUser() {
  const token = (await cookies()).get('auth_session')?.value;
  return token ? db.getSessionUser(token) : null;
}
