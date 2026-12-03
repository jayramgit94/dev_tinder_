import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import api from "../lib/api";
import Button from "./ui/Button";
import Input from "./ui/Input";
import Alert from "./ui/Alert";
import Card from "./ui/Card";
import { fadeUp } from "../lib/motion";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isStrongClientPassword = (pwd) =>
  pwd.length >= 8 &&
  /[a-z]/.test(pwd) &&
  /[A-Z]/.test(pwd) &&
  /\d/.test(pwd) &&
  /[^A-Za-z0-9]/.test(pwd);

export default function Register() {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const navigate = useNavigate();
  const redirectTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
    };
  }, []);

  const passwordsMismatch = Boolean(confirmPassword && password !== confirmPassword);

  const handleRegister = async (e) => {
    e.preventDefault();
    if (isSubmitting || isRedirecting) return;

    setErrorMessage("");
    setSuccessMessage("");

    const trimmedFirst = firstName.trim();
    const trimmedLast = lastName.trim();
    const trimmedEmail = email.trim().toLowerCase();

    if (trimmedFirst.length < 3 || trimmedFirst.length > 30) {
      setErrorMessage("First name must be between 3 and 30 characters.");
      return;
    }
    if (trimmedLast.length > 50) {
      setErrorMessage("Last name must be under 50 characters.");
      return;
    }
    if (!EMAIL_RE.test(trimmedEmail)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }
    if (!isStrongClientPassword(password)) {
      setErrorMessage("Password must be 8+ chars with uppercase, lowercase, number, and symbol.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    try {
      setIsSubmitting(true);
      await api.post("signup", {
        firstName: trimmedFirst,
        ...(trimmedLast ? { lastName: trimmedLast } : {}),
        email: trimmedEmail,
        password,
      });
      setIsRedirecting(true);
      setSuccessMessage("Account created! Redirecting to sign in...");
      redirectTimerRef.current = setTimeout(
        () =>
          navigate("/login", {
            replace: true,
            state: { registeredEmail: trimmedEmail, justRegistered: true },
          }),
        900,
      );
    } catch (error) {
      setErrorMessage(error.message || "Registration failed");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <motion.div {...fadeUp(0)} className="w-full max-w-[420px]">
      <Card className="!p-6 sm:!p-8 lg:!p-10 shadow-xl border-border">
        <div className="mb-7">
          <h2 className="text-2xl font-bold tracking-tight">Create account</h2>
          <p className="text-[15px] text-text-secondary mt-2">Join the developer community</p>
        </div>
        <form onSubmit={handleRegister} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="First name"
              value={firstName}
              placeholder="Ada"
              onChange={(e) => {
                setFirstName(e.target.value);
                if (errorMessage) setErrorMessage("");
              }}
              minLength={3}
              maxLength={30}
              autoComplete="given-name"
              required
            />
            <Input
              label="Last name"
              value={lastName}
              placeholder="Lovelace"
              onChange={(e) => {
                setLastName(e.target.value);
                if (errorMessage) setErrorMessage("");
              }}
              maxLength={50}
              autoComplete="family-name"
            />
          </div>
          <Input
            label="Email"
            type="email"
            value={email}
            placeholder="you@example.com"
            onChange={(e) => {
              setEmail(e.target.value);
              if (errorMessage) setErrorMessage("");
            }}
            autoComplete="email"
            required
          />
          <Input
            label="Password"
            type="password"
            value={password}
            placeholder="••••••••"
            onChange={(e) => {
              setPassword(e.target.value);
              if (errorMessage) setErrorMessage("");
            }}
            hint="8+ chars: uppercase, lowercase, number & symbol"
            autoComplete="new-password"
            required
          />
          <Input
            label="Confirm password"
            type="password"
            value={confirmPassword}
            placeholder="••••••••"
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (errorMessage) setErrorMessage("");
            }}
            error={passwordsMismatch ? "Passwords do not match" : undefined}
            autoComplete="new-password"
            required
          />
          {errorMessage && <Alert variant="error">{errorMessage}</Alert>}
          {successMessage && <Alert variant="success">{successMessage}</Alert>}
          <Button
            type="submit"
            className="w-full mt-2"
            size="lg"
            loading={isSubmitting}
            disabled={isSubmitting || isRedirecting}
          >
            {isSubmitting ? "Creating..." : isRedirecting ? "Redirecting..." : "Create account"}
          </Button>
          <p className="text-center text-[14px] text-text-secondary">
            Have an account?{" "}
            <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300">
              Sign in
            </Link>
          </p>
        </form>
      </Card>
    </motion.div>
  );
}
