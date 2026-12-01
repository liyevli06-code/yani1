import "./ShinyText.css";

type Props = {
  text: string;
  className?: string;
  speed?: number;
  disabled?: boolean;
};

/** A CSS-only animated sheen sweeping across text — the React Bits "ShinyText" pattern,
 *  needing nothing beyond plain CSS (no extra package). */
export default function ShinyText({ text, className = "", speed = 4, disabled = false }: Props) {
  return (
    <span
      className={`shiny-text ${disabled ? "shiny-text-disabled" : ""} ${className}`}
      style={{ animationDuration: `${speed}s` }}
    >
      {text}
    </span>
  );
}
