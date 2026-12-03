import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useDispatch } from "react-redux";
import { motion } from "framer-motion";
import api from "../lib/api";
import { addUser } from "../../utils/userSlice";
import Button from "./ui/Button";
import Input from "./ui/Input";
import Alert from "./ui/Alert";
import Card from "./ui/Card";
import { fadeUp } from "../lib/motion";

export default function Login() {
  const location = useLocation();
  const initialEmail = location.state?.registeredEmail || "";
  const [emailId, setEmailId] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [infoMsg, setInfoMsg] = useState(
    location.state?.justRegistered ? "Account created! Sign in with your new credentials." : "",
  );
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleLogin = async (e) => {
    e.preventDefault();
    setErrorMsg("");
    setInfoMsg("");
    const trimmedEmail = emailId.trim();
    if (!trimmedEmail || !password) {
      setErrorMsg("Email and password are required.");
      return;
    }
    setIsSubmitting(true);
    try {
      const response = await api.post("login", { email: trimmedEmail, password });
      const userData = response.data.user || response.data;
      dispatch(addUser(userData));
      navigate(userData.onboardingComplete ? "/app" : "/app/onboarding", { replace: true });
    } catch (err) {
      setErrorMsg(err.message || "Login failed");
    } finally {
      setIsSubmitting(false);
    }
  };

  const fillDemo = () => {
    setErrorMsg("");
    setInfoMsg("Demo credentials filled. Click Sign in to continue.");
    setEmailId("demo@example.com");
    setPassword("DemoUser123!");
  };

  return (
    <motion.div {...fadeUp(0)} className="w-full max-w-[420px]">
      <Card className="!p-6 sm:!p-8 lg:!p-10 shadow-xl border-border">
        <div className="mb-7">
          <h2 className="text-2xl font-bold tracking-tight">Welcome back</h2>
          <p className="text-[15px] text-text-secondary mt-2">Sign in to continue networking</p>
        </div>
        <form onSubmit={handleLogin} className="space-y-5" noValidate>
          <Input
            label="Email"
            type="email"
            value={emailId}
            placeholder="you@example.com"
            onChange={(e) => {
              setEmailId(e.target.value);
              if (errorMsg) setErrorMsg("");
            }}
            required
            autoComplete="email"
          />
          <Input
            label="Password"
            type="password"
            value={password}
            placeholder="••••••••"
            onChange={(e) => {
              setPassword(e.target.value);
              if (errorMsg) setErrorMsg("");
            }}
            required
            autoComplete="current-password"
          />
          {infoMsg && <Alert variant="success">{infoMsg}</Alert>}
          {errorMsg && <Alert variant="error">{errorMsg}</Alert>}
          <Button type="submit" className="w-full" size="lg" loading={isSubmitting}>
            {isSubmitting ? "Signing in..." : "Sign in"}
          </Button>
          <div className="flex items-center justify-between gap-2 pt-1 text-[13px] text-text-secondary">
            <span>
              New here?{" "}
              <Link to="/register" className="font-semibold text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300">
                Create account
              </Link>
            </span>
            <button
              type="button"
              onClick={fillDemo}
              className="font-medium text-text-secondary hover:text-text-primary underline underline-offset-4 transition-colors"
            >
              Use demo user
            </button>
          </div>
        </form>
      </Card>
    </motion.div>
  );
}
