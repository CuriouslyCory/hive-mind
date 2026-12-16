"use client";

import { useEffect, useId, useState } from "react";
import { Alert } from "../../design-system/alert";
import { Button } from "../../design-system/button";
import { authClient } from "../../lib/auth-client";

export function SignInButton({ callbackURL }: { callbackURL: string }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const id = useId();

  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  useEffect(() => {
    if (failed && document.activeElement === document.body) {
      document.getElementById(id)?.focus();
    }
  }, [failed, id]);

  async function signIn() {
    if (pending) return;
    setPending(true);
    setFailed(false);
    const started = await authClient.signIn.social({ provider: "github", callbackURL }).then(
      ({ error }) => !error,
      () => false,
    );
    if (!started) {
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <>
      <Button
        id={id}
        variant="primary"
        size="lg"
        className="si-cta"
        onClick={signIn}
        disabled={!ready}
        aria-disabled={pending || undefined}
      >
        {pending ? "Signing in…" : "Sign in with GitHub"}
      </Button>
      {failed && (
        <Alert tone="danger" title="Sign-in failed.">
          HiveMind could not start the sign-in with GitHub. Try again.
        </Alert>
      )}
    </>
  );
}
