"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PasswordInput } from "./PasswordInput";
import { TURNSTILE_ENABLED, TurnstileWidget } from "./TurnstileWidget";
import { authClient } from "@/lib/auth/client";
import { authFailureMessage, checkNewPassword, needsEmailVerification } from "@/lib/auth/errors";
import { FORGOT_PASSWORD_URL } from "@/lib/auth/routes";
import { handOffToVerify } from "@/lib/auth/verifyHandoff";
import { BRAND } from "@/lib/brand";

type Mode = "sign-in" | "sign-up";

/** `notice` is a one-line status the sign-in page passes in (password reset, email verified). */
export function AuthForm({ mode, notice }: { mode: Mode; notice?: ReactNode }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isSignUp = mode === "sign-up";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const name = String(form.get("name") ?? "").trim();

    if (isSignUp) {
      const problem = checkNewPassword(password, password);
      if (problem) {
        setError(problem);
        return;
      }
      if (TURNSTILE_ENABLED && !turnstileToken) {
        setError("Please complete the verification check and try again.");
        return;
      }
    }

    setPending(true);
    setError(null);
    try {
      const result = isSignUp
        ? await authClient.signUp.email({
            email,
            password,
            name: name || email.split("@")[0],
            ...(turnstileToken ? { fetchOptions: { headers: { "x-turnstile-token": turnstileToken } } } : {}),
          })
        : await authClient.signIn.email({ email, password });
      if (result.error) {
        setError(result.error.message ?? "That didn't work. Check your details and try again.");
        if (isSignUp && TURNSTILE_ENABLED) setTurnstileReset((n) => n + 1);
        return;
      }
      // With required verification on, sign-up creates the user but no session: go enter the emailed code.
      if (isSignUp && !result.data?.token) {
        router.push(handOffToVerify(email));
        return;
      }
      router.push("/dashboard");
      router.refresh();
    } catch (caught) {
      if (needsEmailVerification(caught)) {
        router.push(handOffToVerify(email));
        return;
      }
      console.error("Auth request failed", caught);
      setError(authFailureMessage(caught));
      if (isSignUp && TURNSTILE_ENABLED) setTurnstileReset((n) => n + 1);
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <form onSubmit={onSubmit} className="card w-full max-w-sm" aria-describedby={error ? "auth-error" : undefined}>
        <h1 className="mb-1">{isSignUp ? "Create your fleet" : `Sign in to ${BRAND.name}`}</h1>
        <p className="text-secondary mb-6 text-sm">
          {isSignUp ? "One account per fleet owner. You can add trucks right after." : "Welcome back."}
        </p>
        {notice}
        {isSignUp && (
          <div className="form-group">
            <label className="form-label" htmlFor="name">Your name</label>
            <input className="form-input" id="name" name="name" autoComplete="name" />
          </div>
        )}
        <div className="form-group">
          <label className="form-label" htmlFor="email">Email</label>
          <input className="form-input" id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <PasswordInput
          id="password"
          label="Password"
          autoComplete={isSignUp ? "new-password" : "current-password"}
          value={password}
          onChange={setPassword}
        />
        {!isSignUp && (
          <div className="-mt-2 mb-4 text-right">
            <Link className="text-accent text-sm" href={FORGOT_PASSWORD_URL}>Forgot password?</Link>
          </div>
        )}
        {isSignUp && <TurnstileWidget onToken={setTurnstileToken} resetSignal={turnstileReset} />}
        {error && <p id="auth-error" role="alert" className="text-danger mb-4 text-sm">{error}</p>}
        <button className="btn btn-primary w-full" type="submit" disabled={pending}>
          {pending ? "Working…" : isSignUp ? "Create account" : "Sign in"}
        </button>
        <p className="text-secondary mt-4 text-center text-sm">
          {isSignUp ? "Already have an account? " : "New here? "}
          <Link className="text-accent" href={isSignUp ? "/auth/sign-in" : "/auth/sign-up"}>
            {isSignUp ? "Sign in" : "Create an account"}
          </Link>
        </p>
      </form>
    </main>
  );
}
