import { useEffect, useRef } from "react";
import { gsap } from "gsap";
import "./CountUp.css";

type Props = {
  value: number;
  format?: (n: number) => string;
  duration?: number;
  className?: string;
};

/**
 * A React Bits-style CountUp: tweens a numeric display from its previous value up to `value`
 * whenever it changes, driven entirely by GSAP (no extra package). Falls back to an instant
 * set under prefers-reduced-motion.
 */
export default function CountUp({ value, format = (n) => Math.round(n).toLocaleString(), duration = 0.9, className = "" }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      el.textContent = format(value);
      prev.current = value;
      return;
    }
    const obj = { n: prev.current };
    const tween = gsap.to(obj, {
      n: value,
      duration,
      ease: "power2.out",
      onUpdate: () => {
        if (el) el.textContent = format(obj.n);
      },
    });
    prev.current = value;
    return () => {
      tween.kill();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <span ref={ref} className={`count-up mono ${className}`}>
      {format(0)}
    </span>
  );
}
