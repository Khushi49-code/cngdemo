// src/components/common/ProtectedRoute.tsx
import { useEffect, ReactNode, useState } from 'react';
import { useRouter } from 'next/router';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import Card from './Card';

interface ProtectedRouteProps {
  children: ReactNode;
  pageName?: string;
  requiredPermissions?: string[];
}

const ADMIN_EMAIL = 'admin@gmail.com';

export default function ProtectedRoute({
  children,
  pageName,
  requiredPermissions,
}: ProtectedRouteProps) {
  const router = useRouter();
  const [isAuthorized, setIsAuthorized] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);

  // Stable key so inline arrays don't re-subscribe the listener on every render
  const permKey = requiredPermissions?.join(',') ?? '';

  useEffect(() => {
    let cancelled = false;

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      console.log('[ProtectedRoute] AUTH STATE:', user?.email ?? null);

      if (!user) {
        console.log('[ProtectedRoute] REDIRECT -> /login (no user)');
        router.replace('/login');
        if (!cancelled) setLoading(false);
        return;
      }

      try {
        const userDoc = await getDoc(doc(db, 'users', user.uid));
        console.log('[ProtectedRoute] USER DOC EXISTS:', userDoc.exists(), userDoc.data());

        const isAdminEmail = user.email?.toLowerCase() === ADMIN_EMAIL;

        if (!userDoc.exists()) {
          // Admin email can always get in, even without a user doc
          if (!cancelled) setIsAuthorized(isAdminEmail);
          return;
        }

        const userData = userDoc.data();
        const pageAccess: string[] = Array.isArray(userData.pageAccess) ? userData.pageAccess : [];
        const permissionsMap: { [key: string]: boolean } = userData.permissions || {};
        const userRole = userData.role || 'user';
        const status = userData.status || 'active';

        // Kick out inactive users even mid-session
        if (status === 'inactive') {
          console.log('[ProtectedRoute] REDIRECT -> /login (inactive)');
          await signOut(auth);
          router.replace(
            '/login?message=Your account has been deactivated. Please contact your administrator.'
          );
          if (!cancelled) setLoading(false);
          return;
        }

        // Admin (by role OR by email) can access everything
        if (userRole === 'admin' || isAdminEmail) {
          if (!cancelled) setIsAuthorized(true);
          return;
        }

        // Supports both permission styles: pageAccess (array) and permissions (map)
        const hasPage = (name: string) =>
          pageAccess.includes(name) || permissionsMap[name] === true;

        if (!pageName && !permKey) {
          if (!cancelled) setIsAuthorized(true);
          return;
        }

        if (pageName && !hasPage(pageName)) {
          if (!cancelled) setIsAuthorized(false);
          return;
        }

        if (permKey) {
          const required = permKey.split(',');
          if (!required.every(hasPage)) {
            if (!cancelled) setIsAuthorized(false);
            return;
          }
        }

        if (!cancelled) setIsAuthorized(true);
      } catch (error) {
        console.error('[ProtectedRoute] Error checking permissions:', error);
        if (!cancelled) setIsAuthorized(false);
      } finally {
        if (!cancelled) setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
    // router is intentionally NOT a dependency (its identity changes on navigation)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageName, permKey]);

  if (loading) {
    return (
      <div className="flex justify-center items-center h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (!isAuthorized) {
    return (
      <div className="container mx-auto px-4 py-8">
        <Card className="text-center py-12">
          <div className="text-6xl mb-4">🔒</div>
          <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
          <p className="text-gray-600 mb-4">
            You don't have permission to access this page.
          </p>
          <button
            onClick={() => router.push('/dashboard')}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
          >
            Go to Dashboard
          </button>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}