import { useId, useState } from "react";
import { cn } from "../../lib/utils";

export default function Input({
  label,
  error,
  hint,
  className,
  id,
  type = "text",
  ...props
}) {
  const generatedId = useId();
  const inputId = id || generatedId;
  const isPasswordField = type === "password";
  const [showPassword, setShowPassword] = useState(false);
  const resolvedType = isPasswordField && showPassword ? "text" : type;

  return (
    <div className="w-full">
      {label && (
        <label htmlFor={inputId} className="block text-[13px] font-medium text-text-primary mb-2">
          {label}
        </label>
      )}
      <div className="relative">
        <input
          id={inputId}
          type={resolvedType}
          className={cn(
            "w-full h-11 px-4 rounded-xl bg-surface-elevated text-text-primary text-[15px] placeholder:text-text-muted",
            "border transition-all duration-200",
            "focus:outline-none focus:ring-2 focus:ring-brand-500/15 focus:border-brand-400",
            isPasswordField && "pr-11",
            error ? "border-red-400 dark:border-red-600" : "border-border hover:border-border-strong",
            className,
          )}
          aria-invalid={error ? "true" : undefined}
          {...props}
        />
        {isPasswordField && (
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface-subtle transition-colors"
            aria-label={showPassword ? "Hide password" : "Show password"}
          >
            {showPassword ? (
              <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-5.94" />
                <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-3.17 4.49" />
                <path d="M1 1l22 22" />
              </svg>
            ) : (
              <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
        )}
      </div>
      {error && (
        <p className="mt-2 text-[13px] text-error" role="alert">{error}</p>
      )}
      {hint && !error && (
        <p className="mt-2 text-[13px] text-text-muted">{hint}</p>
      )}
    </div>
  );
}
