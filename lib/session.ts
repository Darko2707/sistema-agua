import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth, isPrivilegedSessionExpired } from '@/lib/auth';
import { homePathForRole } from '@/lib/role-home';
import { userRepo } from '@/src/infrastructure/db/repositories';
import type { UserRole } from '@/src/application/ports/user.repository';
import { db } from '@/db';
import { fraccionamientos, session as sessionTable } from '@/db/schema';
import { eq } from 'drizzle-orm';

/**
 * Validates session and role for protected layouts.
 */
export async function requireSession(opts?: { roles?: UserRole[] }) {
  const session = await auth.api.getSession({ headers: await headers() });

  if (!session) redirect('/login');

  const currentUser = await userRepo.findById(session.user.id);
  if (!currentUser) redirect('/login');

  if (isPrivilegedSessionExpired(session.session, currentUser.role, currentUser.roles)) {
    await db.delete(sessionTable).where(eq(sessionTable.id, session.session.id));
    redirect('/login?motivo=sesion_expirada');
  }

  // La sesión siempre vuelve a leer el ámbito desde la base, no desde una
  // cookie. Así un cambio de fraccionamiento o una desactivación toma efecto
  // también en páginas renderizadas en servidor.
  if (currentUser.role !== 'admin') {
    if (!currentUser.fraccionamientoId) redirect('/acceso-no-configurado');
    const [fraccionamiento] = await db.select({ activo: fraccionamientos.activo })
      .from(fraccionamientos)
      .where(eq(fraccionamientos.id, currentUser.fraccionamientoId))
      .limit(1);
    if (!fraccionamiento?.activo) redirect('/login');
  }

  const userRoles = new Set([currentUser.role, ...(currentUser.roles ?? [])]);
  if (opts?.roles && !opts.roles.some((r) => userRoles.has(r))) {
    redirect(homePathForRole(currentUser.role));
  }

  return {
    ...session,
    user: {
      ...session.user,
      name: currentUser.name,
      email: currentUser.email,
      role: currentUser.role,
      roles: currentUser.roles ?? [],
      fraccionamientoId: currentUser.fraccionamientoId ?? null,
    },
  };
}
