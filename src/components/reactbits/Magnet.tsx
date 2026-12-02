import { ReactNode, useEffect, useRef } from "react";
import { gsap } from "gsap";
import "./Magnet.css";

type Props = {
  children: ReactNode;
  strength?: number;
  className?: string;
};

/**
 * A React Bits-style Magnet: the wrapped element eases toward the cursor while it's nearby
 * and springs back on leave. Pure GSAP (gsap.to), no extra package. No-ops under
 * prefers-reduced-motion.
 */
export default function Magnet({ children, strength = 18, className = "" }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    function onMove(e: MouseEvent) {
      const rect = el!.getBoundingClientRect();
      const relX = e.clientX - (rect.left + rect.width / 2);
      const relY = e.clientY - (rect.top + rect.height / 2);
      gsap.to(el, { x: relX / strength, y: relY / strength, duration: 0.4, ease: "power2.out" });
    }
    function onLeave() {
      gsap.to(el, { x: 0, y: 0, duration: 0.5, ease: "elastic.out(1, 0.4)" });
    }

    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", onLeave);
    return () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
      gsap.killTweensOf(el);
      gsap.set(el, { x: 0, y: 0 });
    };
  }, [strength]);

  return (
    <div ref={wrapRef} className={`magnet-wrap ${className}`}>
      {children}
    </div>
  );
}
