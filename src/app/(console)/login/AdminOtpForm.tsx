"use client";
import { useActionState } from "react";
import { Field, FormError, Input, SubmitButton } from "@/components/console/Form";
import { adminOtpAction, type AdminOtpState } from "./admin-otp-actions";

export default function AdminOtpForm() {
  const [state, action] = useActionState<AdminOtpState, FormData>(adminOtpAction, {});
  if (state.step === "code") {
    return (
      <div className="mt-4 space-y-4">
        <form action={action} className="space-y-4">
          <p className="text-sm text-muted">{state.notice}</p>
          <input type="hidden" name="intent" value="verify" />
          <input type="hidden" name="email" value={state.email ?? ""} />
          <Field label="Code from the email" htmlFor="admin-code" error={state.error}>
            <Input id="admin-code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
          </Field>
          <SubmitButton className="w-full">Sign in</SubmitButton>
        </form>
        <div className="flex items-center justify-between gap-3 text-sm">
          <form action={action}>
            <input type="hidden" name="intent" value="reset" />
            <button type="submit" className="text-muted hover:text-ink">Use a different email</button>
          </form>
          <form action={action}>
            <input type="hidden" name="intent" value="send" />
            <input type="hidden" name="resend" value="1" />
            <input type="hidden" name="email" value={state.email ?? ""} />
            <button type="submit" className="text-muted hover:text-ink">Email another code</button>
          </form>
        </div>
      </div>
    );
  }
  return (
    <form action={action} className="mt-4 space-y-4">
      <input type="hidden" name="intent" value="send" />
      <FormError message={state.error} />
      <Field label="Email" htmlFor="admin-email">
        <Input id="admin-email" name="email" type="email" autoComplete="email" required defaultValue={state.email ?? ""} placeholder="you@gmail.com" />
      </Field>
      <SubmitButton className="w-full">Email me a code</SubmitButton>
    </form>
  );
}
