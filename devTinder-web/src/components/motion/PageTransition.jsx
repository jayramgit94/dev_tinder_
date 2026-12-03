import { motion, useReducedMotion } from "framer-motion";

export default function PageTransition({ children, className }) {
  const reduced = useReducedMotion();

  if (reduced) {
    return className ? <div className={className}>{children}</div> : children;
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}
