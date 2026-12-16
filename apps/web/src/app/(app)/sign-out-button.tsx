"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "../../lib/auth-client";

export function SignOutButton({ className }: { className?: string } = {}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    if (pending) return;
    setPending(true);
    setFailed(false);
    const signedOut = await authClient.signOut().then(
      ({ error }) => !error,
      () => false,
    );
    if (!signedOut) {
      setFailed(true);
      setPending(false);
      return;
    }
    router.replace("/sign-in");
    router.refresh();
  }

  return (
    <>
      <button type="button" className={className} onClick={signOut} aria-disabled={pending}>
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {failed && <p role="alert">Sign-out failed. Try again.</p>}
    </>
  );
}
