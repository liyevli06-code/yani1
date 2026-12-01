import { useEffect, useRef } from "react";
import { gsap } from "gsap";
import "./SplitText.css";

type Props = {
  text: string;
  className?: string;
  delay?: number;
  duration?: number;
  /** Element tag to render the split text in. */
  as?: "h1" | "h2" | "p" | "span";
};

/**
 * A small, dependency-free character-reveal text component in the React Bits style: splits
 * `text` into one <span> per character and animates them in with GSAP, cleaned up with
 * gsap.context() so re-renders (e.g. a language switch) never leave stray tweens behind.
 */
export default function SplitText({ text, className = "", delay = 0, duration = 0.6, as = "span" }: Props) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      const chars = el.querySelectorAll<HTMLElement>(".split-char");
      gsap.fromTo(
        chars,
        { opacity: 0, yPercent: 60 },
        {
          opacity: 1,
          yPercent: 0,
          duration,
          delay,
          ease: "power3.out",
          stagger: 0.018,
        }
      );
    }, el);
    return () => ctx.revert();
  }, [text, delay, duration]);

  const words = text.split(" ");
  const Tag = as;

  return (
    <Tag ref={ref as any} className={`split-text ${className}`} aria-label={text}>
      {words.map((word, wi) => (
        <span className="split-word" key={`${word}-${wi}`} aria-hidden="true">
          {word.split("").map((char, ci) => (
            <span className="split-char" key={ci}>
              {char}
            </span>
          ))}
          {wi < words.length - 1 ? <span className="split-char">&nbsp;</span> : null}
        </span>
      ))}
    </Tag>
  );
}
